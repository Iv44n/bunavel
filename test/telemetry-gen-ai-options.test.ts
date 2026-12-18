// LLM call recognition's options and edges: Request objects, HTTP errors, non-LLM calls, custom
// endpoints, opt-in content capture (redacted, cut) and the GenAI metrics.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import {
  alwaysOff,
  SpanKind,
  SpanStatusCode,
  TelemetryModule,
  trace,
  type MetricData,
} from 'bunavel/telemetry';
import { startFakeLlm, type FakeLlm, type Json } from './fixtures/fake-llm-server';
import { boot, closeApps, post as postTo } from './fixtures/gen-ai-app';

let llm: FakeLlm;
let base: string;

beforeAll(() => {
  llm = startFakeLlm();
  base = llm.base;
});

afterAll(() => llm.stop());
afterEach(closeApps);

const post = (path: string, body: unknown, init?: RequestInit) => postTo(base, path, body, init);

describe('GenAI options', () => {
  test('a JSON body streamed (Gemini without alt=sse): read as it passes; a cancel reaches the server', async () => {
    const path = '/slow/v1beta/models/gemini-2.5-flash:streamGenerateContent';
    const { clientSpan, exporter } = await boot();
    let res = await post(path, { contents: [] });
    const whole = res.text();

    llm.release();
    expect(JSON.parse(await whole)).toHaveLength(2);

    let span = await clientSpan();

    expect(span.attributes).toMatchObject({
      'gen_ai.request.stream': true,
      'gen_ai.response.id': 'g3',
      'gen_ai.usage.input_tokens': 2,
      'gen_ai.usage.output_tokens': 1,
    });

    exporter.reset();
    res = await post(path, { contents: [] });

    const reader = res.body!.getReader();

    await reader.read();
    await reader.cancel();

    for (let i = 0; i < 50 && !llm.cancelled(); i++) await Bun.sleep(10);

    expect(llm.cancelled()).toBe(true);
    // Ended without waiting for the server, which never finishes.
    span = await clientSpan();
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(span.attributes['gen_ai.usage.input_tokens']).toBeUndefined();
    llm.release();
  });

  test("a by-path POST whose body is not the API's keeps its plain span", async () => {
    const { clientSpan, exporter } = await boot();

    // An SMS-style /v1/messages and a /chat/completions without messages.
    await (await post('/v1/messages', { to: '447700900000', text: 'hi' })).text();

    let span = await clientSpan();

    expect(span.name).toBe('POST');
    expect(span.attributes['gen_ai.operation.name']).toBeUndefined();

    exporter.reset();
    await (await post('/v1/chat/completions', { model: 'gpt-4o', prompt: 'x' })).json();
    span = await clientSpan();
    expect(span.name).toBe('POST');
  });

  test('a JSON response dropped unread ends at GC, flagged, out of the duration metrics', async () => {
    const { clientSpan, metrics } = await boot();

    // The response is never read or kept.
    await (async () => {
      await post('/v1/chat/completions', { model: 'gpt-4o', messages: [] });
    })();

    let span: Awaited<ReturnType<typeof clientSpan>> | undefined;

    for (let i = 0; i < 50 && !span; i++) {
      Bun.gc(true);
      await Bun.sleep(10);
      span = await clientSpan().catch(() => undefined);
    }

    expect(span!.attributes['bunavel.response.abandoned']).toBe(true);

    const data = await metrics.collect();

    expect(data.find((m) => m.name === 'gen_ai.client.inference.duration')).toBeUndefined();
    expect(data.find((m) => m.name === 'http.client.request.duration')).toBeUndefined();
    // Usage unknown (never read): no token histogram either.
    expect(
      data.find((m) => m.name === 'gen_ai.client.inference.operation.input_tokens'),
    ).toBeUndefined();
  });

  test('a sampled-out call still feeds the GenAI metrics', async () => {
    const { metrics, exporter } = await boot(undefined, alwaysOff);

    await (await post('/v1/chat/completions', { model: 'gpt-4o', messages: [] })).json();

    let input: MetricData | undefined;

    for (let i = 0; i < 50 && !input; i++) {
      input = (await metrics.collect()).find(
        (m) => m.name === 'gen_ai.client.inference.operation.input_tokens',
      );

      if (!input) await Bun.sleep(10);
    }

    expect(input!.points[0]!.value).toMatchObject({ count: 1, sum: 9 });
    expect(exporter.spans.filter((s) => s.kind === SpanKind.CLIENT)).toHaveLength(0);
  });

  test('a Request object: its body is read from a clone, the server still gets it', async () => {
    // A known host: a match by path alone needs a body it can read before sending.
    const { clientSpan } = await boot({
      endpoints: [{ host: '127.0.0.1', provider: 'openai', api: 'openai.chat' }],
    });
    const res = await trace.fetch(
      new Request(`${base}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ model: 'gpt-4o-mini', messages: [] }),
      }),
    );

    expect(((await res.json()) as Json).id).toBe('chatcmpl-1');

    const span = await clientSpan();

    expect(span.name).toBe('chat gpt-4o-mini');
    expect(span.attributes['gen_ai.request.model']).toBe('gpt-4o-mini');
  });

  test('a Request with a streamed body past the limit: sent whole, its body not read', async () => {
    const { clientSpan } = await boot({
      endpoints: [{ host: '127.0.0.1', provider: 'openai', api: 'openai.chat' }],
    });
    const chunk = new TextEncoder().encode('x'.repeat(64 * 1024));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 6 * 1024 * 1024) return controller.close();

        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const res = await trace.fetch(
      new Request(`${base}/v1/chat/completions`, { method: 'POST', body, duplex: 'half' }),
    );

    await res.text();

    const span = await clientSpan();

    expect(span.name).toBe('chat');
    expect(span.attributes['gen_ai.request.model']).toBeUndefined();
    expect(span.attributes['gen_ai.response.id']).toBe('chatcmpl-1');
  });

  test('an HTTP error is a failed span, request attributes kept', async () => {
    const { clientSpan } = await boot();

    await (await post('/error/v1/chat/completions', { model: 'gpt-4o', messages: [] })).json();

    const span = await clientSpan();

    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes).toMatchObject({
      'gen_ai.request.model': 'gpt-4o',
      'error.type': '429',
      'http.response.status_code': 429,
    });
  });

  test('a non-LLM call, a GET, and genAi: false keep the plain client span', async () => {
    const { clientSpan, exporter } = await boot();

    await (await trace.fetch(`${base}/v1/chat/completions`)).text();

    let span = await clientSpan();

    expect(span.name).toBe('GET');
    expect(span.attributes['gen_ai.operation.name']).toBeUndefined();

    exporter.reset();
    await (await post('/nothing', { model: 'x' })).text();
    span = await clientSpan();
    expect(span.name).toBe('POST');

    const off = await boot(false);

    await (await post('/v1/chat/completions', { model: 'gpt-4o' })).json();
    expect((await off.clientSpan()).name).toBe('POST');
  });

  test('matchByPath: false leaves unknown hosts alone; a custom endpoint names its provider', async () => {
    const { clientSpan, exporter } = await boot({
      matchByPath: false,
      endpoints: [
        { host: '127.0.0.1', path: '/custom/generate', provider: 'ollama', api: 'openai.chat' },
      ],
    });

    await (await post('/v1/chat/completions', { model: 'gpt-4o', messages: [] })).json();

    let span = await clientSpan();

    expect(span.name).toBe('POST');

    exporter.reset();
    await (await post('/custom/generate', { model: 'llama3.1' })).json();
    span = await clientSpan();
    expect(span.name).toBe('chat llama3.1');
    expect(span.attributes).toMatchObject({
      'gen_ai.provider.name': 'ollama',
      'gen_ai.response.model': 'llama3.1:8b',
      'gen_ai.usage.input_tokens': 3,
    });
  });

  test('a bad endpoint fails at forRoot()', () => {
    expect(() =>
      TelemetryModule.forRoot({
        genAi: { endpoints: [{ provider: 'x', api: 'nope' as 'gemini' }] },
      }),
    ).toThrow(/genAi\.endpoints\[0\]\.api must be one of/);
    expect(() =>
      TelemetryModule.forRoot({ genAi: { endpoints: [{ provider: '', api: 'gemini' }] } }),
    ).toThrow(/provider must be a non-empty string/);
    expect(() => TelemetryModule.forRoot({ genAi: { captureContent: { maxLength: 0 } } })).toThrow(
      /maxLength must be an integer of at least 256/,
    );
  });
});

describe('GenAI content capture (opt-in)', () => {
  test('input, system and output messages, redacted and cut', async () => {
    const { clientSpan } = await boot({ captureContent: { maxLength: 400 } });

    await (
      await post('/v1/messages', {
        model: 'claude-sonnet-4-5',
        system: 'Be brief.',
        messages: [{ role: 'user', content: 'my key is sk-ant-api03-abcdefghijklmnopqrstuvwx ok' }],
      })
    ).json();

    const span = await clientSpan();
    const input = span.attributes['gen_ai.input.messages'] as string;

    expect(input).toContain('"role":"user"');
    expect(input).not.toContain('sk-ant-api03');
    expect(input).toContain('[redacted]');
    expect(JSON.parse(span.attributes['gen_ai.system_instructions'] as string)).toEqual([
      { type: 'text', content: 'Be brief.' },
    ]);
    expect(JSON.parse(span.attributes['gen_ai.output.messages'] as string)).toEqual([
      {
        role: 'assistant',
        parts: [
          { type: 'text', content: 'Hi there' },
          { type: 'tool_call', id: 'tu_1', name: 'lookup', arguments: { q: 'x' } },
        ],
      },
    ]);
  });

  test('streamed output adds up, and a long one is cut to maxLength', async () => {
    const { clientSpan } = await boot({ captureContent: { maxLength: 256 } });

    await (
      await post('/v1/chat/completions', {
        model: 'gpt-4o',
        stream: true,
        messages: [{ role: 'user', content: 'x y '.repeat(200) }],
      })
    ).text();

    const span = await clientSpan();

    expect(JSON.parse(span.attributes['gen_ai.output.messages'] as string)).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'Yo' }] },
    ]);
    const input = JSON.parse(span.attributes['gen_ai.input.messages'] as string);

    // Cut inside the text: still valid JSON, the role kept.
    expect(input[0].role).toBe('user');
    expect(input[0].parts[0].content).toMatch(/^(x y )+.*…$/);
    expect(input[0].parts[0].content.length).toBeLessThan(256);
  });
});

describe('GenAI metrics', () => {
  const find = (data: MetricData[], name: string) => data.find((m) => m.name === name);

  test('a provider error inside a 200 stream: on the GenAI metrics, not the HTTP one', async () => {
    const { metrics, clientSpan } = await boot();

    await (
      await post('/stream-error/v1/messages', { model: 'claude', stream: true, messages: [] })
    ).text();
    await clientSpan();

    const data = await metrics.collect();

    expect(find(data, 'http.client.request.duration')!.points[0]!.attributes['error.type']).toBe(
      undefined,
    );
    expect(
      find(data, 'gen_ai.client.inference.duration')!.points[0]!.attributes['error.type'],
    ).toBe('overloaded_error');
  });

  test('values from the request are cut to 256 characters (span name, attributes)', async () => {
    const { clientSpan } = await boot();
    const model = 'm'.repeat(1000);

    await (await post('/v1/chat/completions', { model, messages: [] })).json();

    const span = await clientSpan();

    expect(span.attributes['gen_ai.request.model']).toBe('m'.repeat(256));
    expect(span.name).toBe(`chat ${'m'.repeat(256)}`);
  });

  test('duration and tokens per operation, token counters', async () => {
    const { metrics, clientSpan } = await boot();

    await (await post('/v1/chat/completions', { model: 'gpt-4o', messages: [] })).json();
    await clientSpan();

    const data = await metrics.collect();
    const duration = find(data, 'gen_ai.client.inference.duration')!;
    const input = find(data, 'gen_ai.client.inference.operation.input_tokens')!;
    const output = find(data, 'gen_ai.client.inference.operation.output_tokens')!;
    const counter = find(data, 'gen_ai.client.inference.usage.input_tokens')!;

    expect(duration.unit).toBe('s');
    expect(duration.points[0]!.attributes).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'openai',
      'gen_ai.request.model': 'gpt-4o',
      'gen_ai.response.model': 'gpt-4o-2024-08-06',
      'server.address': '127.0.0.1',
    });
    expect(input.unit).toBe('{token}');
    expect(input.bounds?.[0]).toBe(1);
    expect(input.points[0]!.value).toMatchObject({ count: 1, sum: 9 });
    expect(output.points[0]!.value).toMatchObject({ count: 1, sum: 3 });
    expect(counter.points[0]!.value).toBe(9);
    expect(counter.points[0]!.attributes['gen_ai.token.modality']).toBe('unknown');
    expect(find(data, 'gen_ai.client.inference.usage.cache_write.input_tokens')).toBeUndefined();
  });

  test('a failed call records its duration with error.type, and no tokens', async () => {
    const { metrics, clientSpan } = await boot();

    await (await post('/error/v1/chat/completions', { model: 'gpt-4o', messages: [] })).json();
    await clientSpan();

    const data = await metrics.collect();
    const duration = find(data, 'gen_ai.client.inference.duration')!;

    expect(duration.points[0]!.attributes['error.type']).toBe('429');
    expect(find(data, 'gen_ai.client.inference.operation.input_tokens')).toBeUndefined();
  });
});
