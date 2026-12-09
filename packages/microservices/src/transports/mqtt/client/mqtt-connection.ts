import type { Socket } from 'bun';
import { OutBuffer } from './mqtt-buffer';
import { MqttProtocolError } from './mqtt-constants';
import { PacketReader } from './mqtt-decoder';
import { writeDisconnect, writePingreq } from './mqtt-encoder';
import type { MqttProperties } from './mqtt-properties';
import { decodePacket, type IncomingPacket } from './mqtt-packets';
import type { MqttTarget } from './mqtt-target';
import { CLOSE_FLUSH_TIMEOUT } from '../../../microservices.constants';

/** What a connection reports to its client. */
export interface ConnectionOwner {
  /** Packets read from one chunk, in order. */
  onPackets(conn: MqttConnection, packets: IncomingPacket[]): void;
  /** The socket closed (or never opened): once per connection, with why when known. */
  onClose(conn: MqttConnection, error: (Error & { code?: string | number }) | undefined): void;
}

/** A buffer over this size is given back once the socket took everything in it. */
const KEEP_BUFFER = 1024 * 1024;

/**
 * One socket to the broker, on Bun.connect: frames and decodes what arrives, and writes
 * what the client encodes into `out` once per tick, in one socket write. Bun's write()
 * takes what the socket can; the rest stays in `out` until the socket drains, and later
 * packets queue behind it. Callbacks given to afterWrite() run once the socket took every
 * byte encoded before them.
 */
export class MqttConnection {
  readonly out = new OutBuffer();
  private socket: Socket<undefined> | undefined;
  private readonly reader: PacketReader;
  private scheduled = false;
  private blocked = false;
  private closed = false;
  /** Bytes the socket took, in all; and the callbacks waiting for a byte count. */
  private accepted = 0;
  private waiters: Array<{ mark: number; fn: (error?: Error) => void }> = [];
  private reason: string | undefined;
  /** Why the connection failed, as an error with a code (a TLS certificate refused). */
  private failure: (Error & { code: string }) | undefined;
  private abortOpen: ((error: Error) => void) | undefined;
  lastWrite = Date.now();
  private keepaliveTimer: ReturnType<typeof setTimeout> | undefined;
  private terminated = false;
  /** disconnect() ran: once `out` is written, the socket is ended. */
  private ending = false;
  private endSent = false;
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  private pingSentAt = 0;
  /** When the last PINGREQ was written into `out`. */
  private lastPing = 0;

  constructor(
    private readonly target: MqttTarget,
    maxPacketSize: number,
    private readonly v5: boolean,
    private readonly owner: ConnectionOwner,
  ) {
    this.reader = new PacketReader(maxPacketSize);
  }

  /**
   * Connects the socket; what was encoded meanwhile goes out then. Never rejects: a failure
   * closes the connection (onClose), as does terminate() while it connects.
   */
  async open(): Promise<void> {
    const { hostname, port, tls, label } = this.target;
    let connecting: Promise<Socket<undefined>>;
    try {
      connecting = Bun.connect({
        hostname,
        port,
        tls,
        socket: {
          binaryType: 'buffer',
          data: (_s, chunk) => this.onData(chunk),
          drain: () => {
            this.blocked = false;
            this.flush();
          },
          close: (_s, error) => this.onClose(error),
          error: (_s, error) => void (this.reason ??= error.message),
          handshake: (s, success, authorizationError) => {
            // With rejectUnauthorized: false only a failed handshake fails: Bun reports an
            // unverified certificate, or one for another name, as an authorizationError (and
            // a name mismatch with success false, even then).
            const lax = typeof tls === 'object' && tls.rejectUnauthorized === false;
            if (lax ? success || authorizationError : success && !authorizationError) return;
            // Reported as an error with a code, as a refused connection is.
            const code =
              (authorizationError as { code?: string } | null)?.code ?? 'ERR_TLS_HANDSHAKE';
            this.failure ??= Object.assign(
              new Error(`TLS: ${authorizationError?.message ?? 'the handshake failed'} (${label})`),
              { code },
            );
            s.terminate();
          },
        },
      });
    } catch (error) {
      return this.onClose(error as Error);
    }
    try {
      const socket = await Promise.race([
        connecting,
        new Promise<never>((_, reject) => (this.abortOpen = reject)),
      ]);
      // Closed, or terminate() came between the connect and here (abortOpen had nothing left
      // to abort).
      if (this.closed || this.terminated) {
        this.socket = socket;
        socket.terminate();
        return;
      }
      this.socket = socket;
      socket.setNoDelay(true);
      this.flush();
    } catch (error) {
      void connecting.then(
        (late) => late.terminate(),
        () => {},
      );
      const e = error as Error & { code?: string };
      // Bun says "Failed to connect": say to where, and why, as `connect ECONNREFUSED host:port`.
      const named =
        e.code && !e.message.includes(e.code)
          ? Object.assign(new Error(`connect ${e.code} ${label}`, { cause: e }), { code: e.code })
          : e;
      this.onClose(named);
    } finally {
      this.abortOpen = undefined;
    }
  }

  /** Writes what is encoded at the end of this tick. */
  schedule(): void {
    if (this.scheduled || this.blocked) return;
    this.scheduled = true;
    queueMicrotask(this.flush);
  }

  /**
   * Runs `fn` once the socket took every byte encoded so far, or with an error once the
   * connection closed before it did.
   */
  afterWrite(fn: (error?: Error) => void): void {
    this.waiters.push({ mark: this.accepted + this.out.pos, fn });
    this.schedule();
  }

  readonly flush = (): void => {
    this.scheduled = false;
    const socket = this.socket;
    const out = this.out;
    if (this.endSent) return this.release();
    if (socket && !this.closed && this.ending && out.pos === 0) {
      this.endSent = true;
      socket.end();
      return this.release();
    }
    if (!socket || this.closed || out.pos === 0) return this.release();
    const size = out.pos;
    const wrote = socket.write(out.buf, 0, size);
    if (wrote < 0) return;
    this.accepted += wrote;
    this.lastWrite = Date.now();
    out.consume(wrote);
    if (wrote < size) this.blocked = true;
    else if (out.buf.length > KEEP_BUFFER) out.buf = Buffer.allocUnsafe(16 * 1024);
    if (this.ending && out.pos === 0) {
      this.endSent = true;
      socket.end();
    }
    this.release();
  };

  private release(): void {
    const waiters = this.waiters;
    if (waiters.length === 0 || waiters[0]!.mark > this.accepted) return;
    let i = 0;
    while (i < waiters.length && waiters[i]!.mark <= this.accepted) i++;
    const ready = waiters.splice(0, i);
    for (const w of ready) w.fn();
  }

  /**
   * Sends a PINGREQ once nothing was written for `seconds`; with no PINGRESP within
   * `timeout` ms, `onTimeout` is called.
   */
  startKeepalive(seconds: number, timeout: number, onTimeout: () => void): void {
    if (seconds <= 0) return;
    const every = seconds * 1000;
    const tick = () => {
      this.keepaliveTimer = undefined;
      if (this.closed) return;
      const now = Date.now();
      let next: number;
      if (this.pingSentAt > 0) {
        const waited = now - this.pingSentAt;
        if (waited >= timeout) return onTimeout();
        // Still waiting for a PINGRESP, past the interval: ping again, or the broker drops us;
        // once an interval at most, and not while the socket still holds the last one.
        if (!this.blocked && now - this.lastWrite >= every && now - this.lastPing >= every)
          this.ping();
        next = Math.min(timeout - waited, every - (Date.now() - this.lastPing));
      } else if (now - this.lastWrite >= every) {
        this.ping();
        this.pingSentAt = now;
        next = Math.min(timeout, every);
      } else next = every - (now - this.lastWrite);
      this.keepaliveTimer = setTimeout(tick, Math.max(next, 10));
      this.keepaliveTimer.unref?.();
    };
    this.keepaliveTimer = setTimeout(tick, every);
    this.keepaliveTimer.unref?.();
  }

  private ping(): void {
    this.lastPing = Date.now();
    writePingreq(this.out);
    this.flush();
  }

  /** A PINGRESP arrived. */
  pong(): void {
    this.pingSentAt = 0;
  }

  /**
   * Sends DISCONNECT after what is still queued, and closes the write side once the socket
   * took all of it, so the broker sees a whole DISCONNECT (and publishes no Will). A socket
   * that doesn't drain within CLOSE_FLUSH_TIMEOUT is dropped.
   */
  disconnect(reasonCode = 0, properties?: MqttProperties): void {
    if (this.closed || this.ending) return;
    writeDisconnect(this.out, this.v5, reasonCode, properties);
    if (!this.socket) return this.terminate(this.reason);
    this.ending = true;
    this.endTimer = setTimeout(
      () => this.terminate('the broker took too long to read'),
      CLOSE_FLUSH_TIMEOUT,
    );
    this.endTimer.unref?.();
    this.flush();
  }

  /** Drops the connection at once, saying why. */
  terminate(reason?: string): void {
    if (reason) this.reason ??= reason;
    this.terminated = true;
    if (this.socket) this.socket.terminate();
    else this.abortOpen?.(new Error(this.reason ?? 'the connection was dropped'));
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    const packets: IncomingPacket[] = [];
    try {
      this.reader.push(chunk, (first, buf, start, end) =>
        packets.push(decodePacket(first, buf, start, end, this.v5)),
      );
    } catch (error) {
      if (!(error instanceof MqttProtocolError)) throw error;
      // The packets read before it still count; then the broker is told why, and dropped.
      this.owner.onPackets(this, packets);
      if (this.v5) {
        writeDisconnect(this.out, true, error.reasonCode);
        this.flush();
      }
      // With a code, so the client reports it as an `error`.
      this.failure ??= Object.assign(new Error(`MQTT: protocol error: ${error.message}`), {
        code: 'ERR_MQTT_PROTOCOL',
      });
      return this.terminate(`protocol error: ${error.message}`);
    }
    if (packets.length > 0) this.owner.onPackets(this, packets);
  }

  private onClose(error?: Error & { code?: string | number }): void {
    if (this.closed) return;
    this.closed = true;
    this.socket = undefined;
    clearTimeout(this.keepaliveTimer);
    clearTimeout(this.endTimer);
    const unsent = this.waiters;
    this.waiters = [];
    const why =
      this.failure ??
      (error && (error.code || !this.reason)
        ? error
        : this.reason
          ? new Error(this.reason, { cause: error })
          : undefined);
    this.owner.onClose(this, why);
    const lost = new Error('Connection closed');
    for (const w of unsent) w.fn(lost);
  }

  get isClosed(): boolean {
    return this.closed;
  }
}
