import type { Server } from 'bun';
import type {
  WebhookRequest,
  WebhookResponse,
  WebhookSendOptions,
  WebhookTransport,
} from '../interfaces/transport.interface';
import { StandardWebhookScheme } from '../signing/builtin-schemes';
import { secretKey } from '../signing/secrets';
import { utf8 } from '../utils/bytes';

/** One request the fake received. */
export interface SentWebhook {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The parsed body's `data`. */
  readonly data: unknown;
  readonly type: string | undefined;
  readonly id: string;
  readonly receivedAt: Date;
  /** Whether a `v1` signature in the request matches `secret` (within a 5 minute window). */
  isSignedWith(secret: string): boolean;
}

/** What the fake answers: a status, or a full reply. */
export type FakeReply =
  number | { status: number; headers?: Record<string, string>; body?: string };

/**
 * A webhook receiver for tests. As a transport (`WebhooksModule.forRoot({ transport: fake })`)
 * it receives in-process, without the network; `listen()` also serves it on a real local
 * port (with `delivery: { allowHttp: true, allowPrivateNetworks: true }`). It records every
 * request and answers 204 unless told otherwise.
 *
 *   fake.respondWith(503, 503, 200);        // the next three requests, then the default
 *   fake.respondWith((req) => req.type === 'a' ? 410 : 204);
 */
export class FakeWebhookReceiver implements WebhookTransport {
  readonly sent: SentWebhook[] = [];
  private queue: FakeReply[] = [];
  private fallback: FakeReply | ((sent: SentWebhook) => FakeReply) = 204;
  private server: Server<unknown> | undefined;

  /** Answer the next requests with these replies, in order; a function answers all of them. */
  respondWith(...replies: [(sent: SentWebhook) => FakeReply] | FakeReply[]): this {
    if (typeof replies[0] === 'function') this.fallback = replies[0];
    else this.queue.push(...(replies as FakeReply[]));

    return this;
  }

  /** Forget what was received and the queued replies. */
  clear(): void {
    this.sent.length = 0;
    this.queue = [];
    this.fallback = 204;
  }

  /** The requests of one message type. */
  ofType(type: string): SentWebhook[] {
    return this.sent.filter((s) => s.type === type);
  }

  async send(request: WebhookRequest, _options: WebhookSendOptions): Promise<WebhookResponse> {
    return this.receive(request.url, new Headers(request.headers), request.body);
  }

  /** Serve on 127.0.0.1 (a free port); resolves the URL to subscribe. */
  listen(path = '/webhooks'): string {
    this.server ??= Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (req) => {
        const reply = await this.receive(req.url, req.headers, await req.text());

        return new Response(reply.body || null, { status: reply.status, headers: reply.headers });
      },
    });

    return `http://127.0.0.1:${this.server.port}${path}`;
  }

  async close(): Promise<void> {
    await this.server?.stop(true);
    this.server = undefined;
  }

  private receive(url: string, headers: Headers, body: string): WebhookResponse {
    const flat: Record<string, string> = {};

    headers.forEach((v, k) => (flat[k] = v));
    let parsed: { type?: unknown; data?: unknown } | undefined;

    try {
      parsed = JSON.parse(body) as typeof parsed;
    } catch {
      parsed = undefined;
    }

    const sent: SentWebhook = {
      url,
      headers: flat,
      body,
      data: parsed?.data,
      type: typeof parsed?.type === 'string' ? parsed.type : undefined,
      id: flat['webhook-id'] ?? '',
      receivedAt: new Date(),
      isSignedWith: (secret) => {
        try {
          new StandardWebhookScheme().verify({ headers, body: utf8(body) }, [secretKey(secret)], {
            tolerance: 5 * 60_000,
            now: Date.now(),
            header: undefined,
          });

          return true;
        } catch {
          return false;
        }
      },
    };

    this.sent.push(sent);
    const pick =
      this.queue.shift() ??
      (typeof this.fallback === 'function' ? this.fallback(sent) : this.fallback);
    const reply = typeof pick === 'number' ? { status: pick } : pick;

    return { status: reply.status, headers: new Headers(reply.headers), body: reply.body ?? '' };
  }
}
