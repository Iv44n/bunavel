/** A message a gateway sent: a reply, an event, a stream item or end, or an exception. */
export type WsTestMessage = {
  event: string;
  data?: unknown;
  id?: string | number;
  done?: boolean;
};

export interface WsTestClientOptions {
  /** Headers for the upgrade request (Bun's WebSocket takes them): auth, cookies, Origin. */
  headers?: Record<string, string>;
  /** How long connecting, `request()`, `next()` and stream items wait, in ms. Default 5000. */
  timeout?: number;
}

/** An `exception` event answering a `request()` or `stream()`. */
export class WsTestError extends Error {
  constructor(readonly payload: { status?: string; message?: string } & Record<string, unknown>) {
    super(typeof payload.message === 'string' ? payload.message : 'WebSocket exception');
    this.name = 'WsTestError';
  }
}

type Pending = { push(m: WsTestMessage): void; fail(e: Error): void };

/**
 * A small typed client for testing gateways: send with an ack, read streams, await events.
 *
 *   const ws = await connectWs(new URL('/chat', server.url), { headers: { authorization } });
 *   expect(await ws.request('join', { room: 'a' })).toEqual({ joined: 'a' });
 *   expect((await ws.next('said')).data).toEqual({ text: 'hi' });
 *   await ws.close();
 */
export class WsTestClient {
  /** Every message received, in order. */
  readonly messages: WsTestMessage[] = [];
  /** Resolves when the connection closes. */
  readonly closed: Promise<{ code: number; reason: string }>;
  private readonly queue: WsTestMessage[] = [];
  private readonly waiters: Array<{ event?: string; resolve(m: WsTestMessage): void }> = [];
  private readonly pending = new Map<string, Pending>();
  private nextId = 0;

  constructor(
    readonly raw: WebSocket,
    private readonly timeout: number,
  ) {
    this.closed = new Promise((resolve) => {
      raw.addEventListener('close', (e) => {
        const error = new Error(`WebSocket closed (${e.code})`);

        for (const p of this.pending.values()) p.fail(error);

        this.pending.clear();
        resolve({ code: e.code, reason: e.reason });
      });
    });
    raw.addEventListener('message', (e) =>
      this.receive(JSON.parse(String(e.data)) as WsTestMessage),
    );
  }

  /** Sends `{ event, data, id? }` without waiting for anything. */
  send(event: string, data?: unknown, id?: string | number): void {
    this.raw.send(JSON.stringify(id === undefined ? { event, data } : { event, data, id }));
  }

  /** Sends with an id and resolves with the reply's data; rejects with a WsTestError on an exception. */
  request<T = unknown>(event: string, data?: unknown): Promise<T> {
    const id = `t${this.nextId++}`;

    return this.withTimeout(
      new Promise<T>((resolve, reject) => {
        this.pending.set(id, {
          push: (m) => {
            this.pending.delete(id);

            if (m.event === 'exception') reject(new WsTestError(m.data as WsTestError['payload']));
            else resolve(m.data as T);
          },
          fail: reject,
        });
        this.send(event, data, id);
      }),
      `request('${event}')`,
      () => this.pending.delete(id),
    );
  }

  /** Sends with an id and yields each streamed item until the end marker; throws on an exception. */
  async *stream<T = unknown>(event: string, data?: unknown): AsyncGenerator<T> {
    const id = `t${this.nextId++}`;
    const items: Array<WsTestMessage | Error> = [];
    let wake: (() => void) | undefined;

    this.pending.set(id, {
      push: (m) => {
        items.push(m);
        wake?.();
      },
      fail: (e) => {
        items.push(e);
        wake?.();
      },
    });
    this.send(event, data, id);

    try {
      for (;;) {
        if (items.length === 0) {
          await this.withTimeout(new Promise<void>((r) => (wake = r)), `stream('${event}')`);
          wake = undefined;
          continue;
        }

        const m = items.shift()!;

        if (m instanceof Error) throw m;

        if (m.event === 'exception') throw new WsTestError(m.data as WsTestError['payload']);

        if (m.done) return;

        yield m.data as T;
      }
    } finally {
      this.pending.delete(id);
    }
  }

  /** The next message not answering a request() or stream() (of `event`, when given). */
  next(event?: string): Promise<WsTestMessage> {
    const i = this.queue.findIndex((m) => event === undefined || m.event === event);

    if (i !== -1) return Promise.resolve(this.queue.splice(i, 1)[0]!);

    let waiter!: { event?: string; resolve(m: WsTestMessage): void };

    return this.withTimeout(
      new Promise<WsTestMessage>((resolve) => {
        waiter = { event, resolve };
        this.waiters.push(waiter);
      }),
      `next(${event === undefined ? '' : `'${event}'`})`,
      () => this.waiters.splice(this.waiters.indexOf(waiter), 1),
    );
  }

  /** Closes the connection and resolves once it is closed. */
  close(code?: number, reason?: string): Promise<{ code: number; reason: string }> {
    if (this.raw.readyState < WebSocket.CLOSING) this.raw.close(code, reason);

    return this.closed;
  }

  private receive(m: WsTestMessage): void {
    this.messages.push(m);
    const p = m.id === undefined ? undefined : this.pending.get(String(m.id));

    if (p) return p.push(m);

    const i = this.waiters.findIndex((w) => w.event === undefined || w.event === m.event);

    if (i !== -1) return this.waiters.splice(i, 1)[0]!.resolve(m);

    this.queue.push(m);
  }

  private withTimeout<T>(promise: Promise<T>, what: string, onTimeout?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.();
        reject(new Error(`WsTestClient: ${what} timed out after ${this.timeout} ms`));
      }, this.timeout);
    });

    return Promise.race([promise, timedOut]).finally(() => clearTimeout(timer));
  }
}

/**
 * Opens a WebSocket to a gateway (an http(s) URL becomes ws(s)) and resolves once it is
 * open; rejects when the upgrade is refused.
 */
export function connectWs(
  url: string | URL,
  options: WsTestClientOptions = {},
): Promise<WsTestClient> {
  const target = new URL(url);

  if (target.protocol === 'http:') target.protocol = 'ws:';
  else if (target.protocol === 'https:') target.protocol = 'wss:';

  const timeout = options.timeout ?? 5000;
  // Bun's WebSocket takes upgrade headers as a second argument.
  const raw = new (
    WebSocket as unknown as new (url: URL, init: { headers?: Record<string, string> }) => WebSocket
  )(target, { headers: options.headers });
  const client = new WsTestClient(raw, timeout);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      raw.close();
      reject(new Error(`connectWs: ${target} did not open within ${timeout} ms`));
    }, timeout);

    raw.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(client);
    });
    raw.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error(`connectWs: ${target} refused the WebSocket`));
    });
  });
}
