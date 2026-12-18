// A fake OTLP/HTTP collector on Bun.serve: records every request, decodes JSON bodies, and
// answers with whatever status the test queues up (for retries and failures).
import type { Server } from 'bun';

export interface Received {
  path: string;
  headers: Headers;
  contentType: string;
  /** The Content-Encoding header (`gzip`), if any. */
  encoding?: string;
  /** The body as sent (compressed when `encoding` is set). */
  raw: Uint8Array;
  /** The body, decompressed. */
  body: Uint8Array;
  json?: Record<string, unknown>;
}

interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Array<{ key: string; value: Record<string, unknown> }>;
  events?: Array<{
    name: string;
    attributes: Array<{ key: string; value: Record<string, unknown> }>;
  }>;
  status: { code: number; message?: string };
}

export class OtlpCollector {
  readonly received: Received[] = [];
  /** Statuses to answer with, in order; then 200. */
  readonly replies: Array<number | { status: number; retryAfter?: string }> = [];
  private server: Server<unknown> | undefined;

  start(): this {
    this.server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const raw = new Uint8Array(await req.arrayBuffer());
        const encoding = req.headers.get('content-encoding') ?? undefined;
        // Gzipped bodies are decompressed, as a collector does: `raw` keeps what came.
        const body = encoding === 'gzip' ? Bun.gunzipSync(raw) : raw;
        const contentType = req.headers.get('content-type') ?? '';
        const entry: Received = {
          path: new URL(req.url).pathname,
          headers: req.headers,
          contentType,
          encoding,
          raw,
          body,
        };

        if (contentType.includes('json')) entry.json = JSON.parse(new TextDecoder().decode(body));

        this.received.push(entry);
        const next = this.replies.shift();

        if (next === undefined) return Response.json({});

        const r = typeof next === 'number' ? { status: next } : next;

        return new Response('nope', {
          status: r.status,
          headers: r.retryAfter ? { 'retry-after': r.retryAfter } : {},
        });
      },
    });

    return this;
  }

  get url(): string {
    return `http://127.0.0.1:${this.server!.port}`;
  }

  /** Every span received over JSON, flattened. */
  spans(): OtlpSpan[] {
    const out: OtlpSpan[] = [];

    for (const r of this.received) {
      const rs = (r.json?.resourceSpans ?? []) as Array<{
        scopeSpans: Array<{ spans: OtlpSpan[] }>;
      }>;

      for (const resource of rs) for (const scope of resource.scopeSpans) out.push(...scope.spans);
    }

    return out;
  }

  span(name: string | RegExp): OtlpSpan | undefined {
    return this.spans().find((s) =>
      typeof name === 'string' ? s.name === name : name.test(s.name),
    );
  }

  async stop(): Promise<void> {
    await this.server?.stop(true);
  }
}

/** An attribute's value from an OTLP key/value list. */
export function attr(
  attributes: Array<{ key: string; value: Record<string, unknown> }> | undefined,
  key: string,
): unknown {
  const v = attributes?.find((a) => a.key === key)?.value;

  if (!v) return undefined;

  if ('stringValue' in v) return v.stringValue;

  if ('intValue' in v) return Number(v.intValue);

  if ('doubleValue' in v) return v.doubleValue;

  if ('boolValue' in v) return v.boolValue;

  return v;
}

export async function waitFor(fn: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(10);
  }
}
