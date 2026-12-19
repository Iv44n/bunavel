// HttpClient requests under TelemetryModule's GenAI recognition and the patched global fetch:
// an LLM call keeps its GenAI span and metrics, and other fetches a transport makes keep theirs.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import { HttpClient, type HttpTransport } from 'bunavel/http-client';
import {
  InMemorySpanExporter,
  Metrics,
  SpanKind,
  Telemetry,
  TelemetryModule,
  trace,
  type SpanData,
} from 'bunavel/telemetry';
import { startFakeLlm, type FakeLlm } from './fixtures/fake-llm-server';
import { base, resetServer } from './fixtures/http-client-server';

let llm: FakeLlm;
const apps: Application[] = [];

beforeAll(() => {
  llm = startFakeLlm();
});
afterAll(() => llm.stop());
beforeEach(resetServer);
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(globalFetch: boolean) {
  const exporter = new InMemorySpanExporter();

  @Module({
    imports: [
      TelemetryModule.forRoot({
        tracing: { exporter, instrument: { fetch: globalFetch ? 'global' : true } },
        metrics: { prometheus: false },
      }),
    ],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  await app.init();

  const telemetry = app.get(Telemetry);

  /** The CLIENT spans, once `n` of them ended. */
  async function clients(n: number): Promise<SpanData[]> {
    for (let i = 0; i < 100; i++) {
      await telemetry.forceFlush();

      const spans = exporter.spans.filter((s) => s.kind === SpanKind.CLIENT);

      if (spans.length >= n) return spans;

      await Bun.sleep(10);
    }

    throw new Error(`fewer than ${n} client spans`);
  }

  return { clients, metrics: app.get(Metrics) };
}

const message = { model: 'claude-sonnet-4-5', messages: [] };

describe.each([false, true])('HttpClient LLM calls (global fetch patched: %p)', (globalFetch) => {
  test('one span, named and filled in as a GenAI call, and the GenAI metrics', async () => {
    const { clients, metrics } = await boot(globalFetch);
    const http = new HttpClient({ baseUrl: llm.base });

    await trace.startActiveSpan('handler', () => http.post('/v1/messages', { json: message }));

    await clients(1);
    // Give a second span (the patched fetch's own) time to show up, if one were made.
    await Bun.sleep(50);

    const spans = await clients(1);

    expect(spans).toHaveLength(1);
    expect(spans[0]!.name).toBe('chat claude-sonnet-4-5');
    expect(spans[0]!.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 15,
      'gen_ai.usage.output_tokens': 4,
    });

    const data = await metrics.collect();

    expect(
      data.find((m) => m.name === 'gen_ai.client.inference.operation.input_tokens'),
    ).toBeDefined();
  });

  test('a streamed LLM call ends its span once the stream is read', async () => {
    const { clients } = await boot(globalFetch);
    const http = new HttpClient({ baseUrl: llm.base });

    await trace.startActiveSpan('handler', () =>
      http.post('/v1/messages', { json: { ...message, stream: true }, responseType: 'text' }),
    );

    const [span] = await clients(1);

    expect(span!.attributes).toMatchObject({
      'gen_ai.request.stream': true,
      'gen_ai.usage.output_tokens': 7,
    });
  });
});

test('another fetch a transport makes gets its own span and traceparent (global fetch)', async () => {
  const { clients } = await boot(true);
  const token: { traceparent?: string | null } = {};

  const transport: HttpTransport = async (url, init) => {
    // A token fetch of the transport's own: not the request HttpClient observes.
    const echo = (await (await fetch(`${base}/echo`)).json()) as { traceparent: string | null };

    token.traceparent = echo.traceparent;

    return fetch(url, init);
  };

  const http = new HttpClient({ baseUrl: base, transport });

  await trace.startActiveSpan('handler', () => http.get('/user'));

  const spans = await clients(2);
  const outer = spans.find((s) => s.attributes['url.full'] === `${base}/user`)!;
  const inner = spans.find((s) => s.attributes['url.full'] === `${base}/echo`)!;

  expect(spans).toHaveLength(2);
  expect(inner.parentSpanId).toBe(outer.spanId);
  expect(token.traceparent).toContain(inner.spanId);
});
