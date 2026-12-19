import type { Socket } from 'bun';
import { connectionTarget, type RedisTarget } from './redis-target';
import { RespCommands, type ReplyKind } from './resp-commands';
import { RespOversized, RespProtocolError, RespReader, type RespValue } from './resp-reader';

/** A message on a channel matched by a subscribed pattern. */
export type PatternMessageHandler = (pattern: string, channel: string, message: string) => void;

/** What the Redis server uses to receive messages by glob pattern (PSUBSCRIBE). */
export interface PatternSubscriber {
  /** Subscribe to `patterns`; resolves once Redis confirmed every one (connects first). */
  psubscribe(patterns: readonly string[]): Promise<void>;
  /** Unsubscribe from every pattern; the connection stays open until close(). */
  punsubscribe(): Promise<void>;
  close(): Promise<void>;
}

export interface PatternSubscriberOptions {
  /** Largest message kept, in bytes: a bigger one is skipped (onOversized). */
  maxBytes: number;
  /** ms to connect, and for Redis to answer any command, before the connection is dropped. */
  timeout: number;
  /** ms between PINGs on a quiet connection, to notice one that went silent. Default 30s. */
  pingInterval?: number;
  /** A message over maxBytes was skipped. */
  onOversized?: (channel: string, size: number) => void;
  /** The connection dropped or a reconnect failed (it is retried). */
  onError?: (error: Error) => void;
}

const FIRST_RETRY_DELAY = 100;
const MAX_RETRY_DELAY = 5000;
const DEFAULT_PING_INTERVAL = 30_000;

/**
 * PSUBSCRIBE on a connection of its own, on Bun.connect: Bun's RedisClient (1.5.0) takes no
 * listener for PSUBSCRIBE, so it can't deliver the pmessages it receives, and doesn't restore
 * patterns after a reconnect (oven-sh/bun#50300). Every command, the
 * handshake included, must be answered within `timeout` or the connection is dropped; a
 * quiet connection is PINGed. After a drop it reconnects with backoff and subscribes its
 * patterns again.
 */
export class RespPatternSubscriber implements PatternSubscriber {
  private readonly target: RedisTarget;
  private readonly patterns = new Set<string>();
  private socket: Socket<undefined> | undefined;
  private connecting: Promise<void> | undefined;
  /** Connected once: later failures are retried, not reported to psubscribe(). */
  private connectedOnce = false;
  private closed = false;
  private closing: (() => void) | undefined;
  private readonly closedSignal = new Promise<void>((resolve) => (this.closing = resolve));
  private readonly commands = new RespCommands();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private lastHeard = 0;
  private attempts = 0;
  /** Why the socket went away (its error, a timeout), for the rejections that follow. */
  private reason: string | undefined;

  constructor(
    url: string,
    tls: unknown,
    private readonly onMessage: PatternMessageHandler,
    private readonly options: PatternSubscriberOptions,
  ) {
    this.target = connectionTarget(url, tls);
  }

  async psubscribe(patterns: readonly string[]): Promise<void> {
    if (this.closed) throw new Error('Pattern subscriber closed');

    const fresh = patterns.filter((p) => !this.patterns.has(p));

    for (const p of fresh) this.patterns.add(p);

    // Between reconnects: subscribed with the others once the connection is back.
    if (!this.socket) return this.connectedOnce ? undefined : this.connect();

    if (fresh.length > 0) await this.command(['PSUBSCRIBE', ...fresh], fresh.length, 'psubscribe');
  }

  async punsubscribe(): Promise<void> {
    const patterns = [...this.patterns];

    this.patterns.clear();

    if (!this.socket || patterns.length === 0) return;

    // Bounded like every command: a silent server can't hold the drain.
    await this.command(['PUNSUBSCRIBE', ...patterns], patterns.length, 'punsubscribe').catch(
      () => {},
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;

    this.closed = true;
    this.closing?.();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    clearInterval(this.pingTimer);
    const socket = this.socket;

    this.socket = undefined;
    this.commands.failAll(new Error('Pattern subscriber closed'));
    socket?.terminate();
  }

  /** Connect, authenticate, select the db and subscribe every pattern: once at a time. */
  private connect(): Promise<void> {
    return (this.connecting ??= this.open().finally(() => (this.connecting = undefined)));
  }

  private async open(): Promise<void> {
    const reader = new RespReader(this.options.maxBytes);
    const { hostname, port, unix, tls, username, password, db, label } = this.target;

    this.reason = undefined;
    const handlers = this.socketHandlers(reader);
    const connecting = unix
      ? Bun.connect({ unix, tls, socket: handlers })
      : Bun.connect({ hostname, port, tls, socket: handlers });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.options.timeout);
    });
    const socket = await Promise.race([
      connecting,
      timedOut,
      this.closedSignal.then(() => 'closed' as const),
    ])
      .catch((error: unknown) => {
        throw new Error(`Could not connect to ${label}: ${(error as Error).message}`, {
          cause: error,
        });
      })
      .finally(() => clearTimeout(timer));

    if (typeof socket === 'string') {
      void connecting.then(
        (late) => late.terminate(),
        () => {},
      );
      throw new Error(
        socket === 'closed'
          ? 'Pattern subscriber closed'
          : `Could not connect to ${label} within ${this.options.timeout}ms`,
      );
    }

    this.socket = socket;
    socket.setKeepAlive(true, this.options.pingInterval ?? DEFAULT_PING_INTERVAL);
    const steps: Array<Promise<void>> = [];

    if (password !== undefined)
      steps.push(this.command(username ? ['AUTH', username, password] : ['AUTH', password]));

    if (db) steps.push(this.command(['SELECT', String(db)]));

    const patterns = [...this.patterns];

    if (patterns.length > 0)
      steps.push(this.command(['PSUBSCRIBE', ...patterns], patterns.length, 'psubscribe'));

    try {
      await Promise.all(steps);
    } catch (error) {
      this.drop(socket, (error as Error).message);
      throw new Error(`Redis at ${label} refused the subscriber: ${(error as Error).message}`, {
        cause: error,
      });
    }

    if (this.closed) throw new Error('Pattern subscriber closed');

    this.connectedOnce = true;
    this.attempts = 0;
    this.watch();
  }

  /** What the socket reports to: data, drain, close, and why it closed (an error, TLS). */
  private socketHandlers(reader: RespReader) {
    return {
      binaryType: 'uint8array' as const,
      data: (s: Socket<undefined>, chunk: Uint8Array) => this.onData(s, reader, chunk),
      drain: (s: Socket<undefined>) => this.commands.flush(s),
      close: (s: Socket<undefined>, error?: Error) => this.lost(s, error),
      error: (_s: Socket<undefined>, error: Error) => void (this.reason ??= error.message),
      // A TLS certificate refused: say why, not only that the connection closed.
      handshake: (_s: Socket<undefined>, success: boolean, authorizationError: Error | null) => {
        if (!success || authorizationError)
          this.reason ??= `TLS: ${authorizationError?.message ?? 'the handshake failed'}`;
      },
    };
  }

  /** PING a connection that has been quiet for a while: a silent one is dropped. */
  private watch(): void {
    clearInterval(this.pingTimer);
    const every = this.options.pingInterval ?? DEFAULT_PING_INTERVAL;

    this.lastHeard = Date.now();
    this.pingTimer = setInterval(() => {
      if (this.socket && Date.now() - this.lastHeard >= every)
        this.command(['PING']).catch(() => {});
    }, every);
    this.pingTimer.unref?.();
  }

  private onData(socket: Socket<undefined>, reader: RespReader, chunk: Uint8Array): void {
    this.lastHeard = Date.now();
    const values: RespValue[] = [];

    try {
      reader.push(chunk, (value) => values.push(value));
    } catch (error) {
      if (!(error instanceof RespProtocolError)) throw error;

      this.drop(socket, `a reply that can't be read (${error.message})`);
    }

    // Outside the parser: a message handler that throws is not the protocol's fault.
    for (const value of values) this.onValue(value);
  }

  /** Send a command; resolves once its `count` replies (or confirmations) arrived. */
  private command(args: string[], count = 1, kind: ReplyKind = 'reply'): Promise<void> {
    const socket = this.socket;

    if (!socket) return Promise.reject(new Error('Not connected to Redis'));

    return this.commands.send(socket, args, count, kind, this.options.timeout, (reason) =>
      this.drop(socket, reason),
    );
  }

  private onValue(value: RespValue): void {
    if (Array.isArray(value) && typeof value[0] === 'string') {
      const [kind, a, b, c] = value;

      if (kind === 'pmessage') {
        if (typeof a !== 'string' || typeof b !== 'string') return;

        if (c instanceof RespOversized) this.options.onOversized?.(b, c.size);
        else if (typeof c === 'string') this.deliver(a, b, c);

        return;
      }

      if (kind === 'psubscribe' || kind === 'punsubscribe') return this.commands.confirmed(kind);
    }

    this.commands.replied(value);
  }

  private deliver(pattern: string, channel: string, message: string): void {
    try {
      this.onMessage(pattern, channel, message);
    } catch (error) {
      this.options.onError?.(
        new Error(`a message on "${channel}" failed: ${(error as Error).message}`),
      );
    }
  }

  /** Drop the connection, saying why: lost() then retries. */
  private drop(socket: Socket<undefined>, reason: string): void {
    this.reason ??= reason;
    socket.terminate();
  }

  /** The connection closed: fail what waited on it, and reconnect unless closed. */
  private lost(socket: Socket<undefined>, error?: Error): void {
    if (this.socket !== socket) return;

    this.socket = undefined;
    clearInterval(this.pingTimer);
    const reason = this.reason ?? error?.message ?? 'closed by the server';

    this.commands.failAll(new Error(`Redis connection to ${this.target.label} closed: ${reason}`));

    // A first connect that fails is psubscribe()'s to report; a reconnect in progress is
    // retried by retry().
    if (this.closed || !this.connectedOnce || this.connecting) return;

    this.options.onError?.(new Error(`disconnected (${reason}); reconnecting`));
    this.retry();
  }

  private retry(): void {
    if (this.closed || this.retryTimer) return;

    const delay = Math.min(FIRST_RETRY_DELAY * 2 ** this.attempts, MAX_RETRY_DELAY);

    this.attempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;

      if (this.closed || this.socket) return;

      this.connect().catch((error: unknown) => {
        if (this.closed) return;

        this.options.onError?.(error as Error);
        this.retry();
      });
    }, delay);
  }
}
