// LLM calls through trace.fetch(): GenAI semantic-convention attributes read from each provider's
// JSON and SSE (served by a local fake: no real API, no keys), and streams observed as the caller
// reads them, never buffered.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SpanKind, SpanStatusCode, Telemetry } from 'bunavel/telemetry';
import {
  anthropicEvents,
  sse,
  startFakeLlm,
  type FakeLlm,
  type Json,
} from './fixtures/fake-llm-server';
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
const release = () => llm.release();

describe('GenAI spans for LLM calls', () => {
  test('Anthropic Messages, JSON: request and response attributes, span named after the model', async () => {
    const { clientSpan } = await boot();
    const res = await post('/v1/messages', {
      model: 'claude-sonnet-4-5',
      max_tokens: 1024,
      temperature: 0.2,
      top_k: 40,
      stop_sequences: ['END'],
      messages: [{ role: 'user', content: 'Hi' }],
    });

    expect(((await res.json()) as Json).id).toBe('msg_02');

    const span = await clientSpan();

    expect(span.name).toBe('chat claude-sonnet-4-5');
    expect(span.attributes).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-4-5',
      'gen_ai.request.max_tokens': 1024,
      'gen_ai.request.temperature': 0.2,
      'gen_ai.request.top_k': 40,
      'gen_ai.request.stop_sequences': ['END'],
      'gen_ai.response.id': 'msg_02',
      'gen_ai.response.model': 'claude-sonnet-4-5-20250929',
      'gen_ai.response.finish_reasons': ['tool_use'],
      // Anthropic counts cached input apart: the total includes it.
      'gen_ai.usage.input_tokens': 15,
      'gen_ai.usage.output_tokens': 4,
      'gen_ai.usage.cache_read.input_tokens': 2,
      'gen_ai.usage.cache_write.input_tokens': 3,
      'server.address': '127.0.0.1',
      'http.response.status_code': 200,
    });
    expect(span.attributes['gen_ai.request.stream']).toBeUndefined();
    // Content is off by default.
    expect(span.attributes['gen_ai.input.messages']).toBeUndefined();
    expect(span.attributes['gen_ai.output.messages']).toBeUndefined();
  });

  test('Anthropic Messages, SSE: usage from the stream, the caller reads every byte', async () => {
    const { clientSpan } = await boot();
    const res = await post('/v1/messages', {
      model: 'claude-sonnet-4-5',
      stream: true,
      messages: [],
    });

    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.url).toBe(`${base}/v1/messages`);
    expect(res.clone().url).toBe(`${base}/v1/messages`);

    // The body's type is what plain fetch() gives.
    const plain = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      body: JSON.stringify({ model: 'claude-sonnet-4-5', stream: true, messages: [] }),
    });

    expect((await res.clone().blob()).type).toBe((await plain.blob()).type);
    expect(await res.text()).toBe(sse(anthropicEvents));

    const span = await clientSpan();

    expect(span.attributes).toMatchObject({
      'gen_ai.request.stream': true,
      'gen_ai.response.id': 'msg_01',
      'gen_ai.response.finish_reasons': ['end_turn'],
      'gen_ai.usage.input_tokens': 25,
      'gen_ai.usage.output_tokens': 7,
      'gen_ai.usage.cache_read.input_tokens': 5,
    });
    expect(span.attributes['gen_ai.response.time_to_first_chunk']).toBeGreaterThan(0);
  });

  test('a stream reaches the caller as it arrives, and the span ends only when it ends', async () => {
    const { clientSpan, exporter, app } = await boot();
    const res = await post('/slow/v1/messages', {
      model: 'claude-sonnet-4-5',
      stream: true,
      messages: [],
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';

    // The first events arrive while the server still holds the rest.
    while (!seen.includes('text_delta')) seen += decoder.decode((await reader.read()).value);

    await app.get(Telemetry).forceFlush();
    expect(exporter.spans.find((s) => s.kind === SpanKind.CLIENT)).toBeUndefined();

    release();

    for (let r = await reader.read(); !r.done; r = await reader.read())
      seen += decoder.decode(r.value);

    expect(seen).toBe(sse(anthropicEvents));
    expect((await clientSpan()).attributes['gen_ai.usage.output_tokens']).toBe(7);
  });

  test('a stream the caller cancels ends the span with what was seen, not failed', async () => {
    const { clientSpan } = await boot();
    const res = await post('/slow/v1/messages', {
      model: 'claude-sonnet-4-5',
      stream: true,
      messages: [],
    });
    const reader = res.body!.getReader();

    await reader.read();
    await reader.cancel();

    // The cancel reaches the server.
    for (let i = 0; i < 50 && !llm.cancelled(); i++) await Bun.sleep(10);

    expect(llm.cancelled()).toBe(true);
    release();

    const span = await clientSpan();

    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(span.attributes['gen_ai.response.id']).toBe('msg_01');
    expect(span.attributes['gen_ai.usage.input_tokens']).toBe(25);
  });

  test('an error event in a stream fails the span with its type', async () => {
    const { clientSpan } = await boot();
    const res = await post('/stream-error/v1/messages', {
      model: 'claude-sonnet-4-5',
      stream: true,
      messages: [],
    });

    await res.text();

    const span = await clientSpan();

    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes['error.type']).toBe('overloaded_error');
  });

  test('OpenAI Chat Completions, JSON and SSE (usage on the last chunk)', async () => {
    const { clientSpan, exporter } = await boot();

    await (
      await post('/v1/chat/completions', {
        model: 'gpt-4o',
        max_completion_tokens: 256,
        n: 2,
        seed: 7,
        stop: 'x',
        frequency_penalty: 0.5,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: 'Hi' }],
      })
    ).json();

    let span = await clientSpan();

    expect(span.name).toBe('chat gpt-4o');
    expect(span.attributes).toMatchObject({
      'gen_ai.provider.name': 'openai',
      'gen_ai.request.max_tokens': 256,
      'gen_ai.request.choice.count': 2,
      'gen_ai.request.seed': 7,
      'gen_ai.request.stop_sequences': ['x'],
      'gen_ai.request.frequency_penalty': 0.5,
      'gen_ai.output.type': 'json',
      'gen_ai.response.id': 'chatcmpl-1',
      'gen_ai.response.model': 'gpt-4o-2024-08-06',
      'gen_ai.response.finish_reasons': ['stop'],
      'gen_ai.response.service_tier': 'default',
      'gen_ai.usage.input_tokens': 9,
      'gen_ai.usage.output_tokens': 3,
      'gen_ai.usage.cache_read.input_tokens': 4,
      'gen_ai.usage.reasoning.output_tokens': 1,
    });

    exporter.reset();
    await (
      await post('/v1/chat/completions', { model: 'gpt-4o', stream: true, messages: [] })
    ).text();
    span = await clientSpan();
    expect(span.attributes).toMatchObject({
      'gen_ai.request.stream': true,
      'gen_ai.response.id': 'c1',
      'gen_ai.response.finish_reasons': ['stop'],
      'gen_ai.usage.input_tokens': 11,
      'gen_ai.usage.output_tokens': 2,
    });
  });

  test('OpenAI Responses, JSON (incomplete) and SSE (response.completed)', async () => {
    const { clientSpan, exporter } = await boot();

    await (
      await post('/v1/responses', {
        model: 'gpt-5',
        input: 'Hi',
        max_output_tokens: 50,
        previous_response_id: 'resp_0',
        reasoning: { effort: 'low' },
      })
    ).json();

    let span = await clientSpan();

    expect(span.attributes).toMatchObject({
      'gen_ai.request.max_tokens': 50,
      'gen_ai.request.previous_response.id': 'resp_0',
      'gen_ai.request.reasoning.level': 'low',
      'gen_ai.response.id': 'resp_2',
      'gen_ai.response.finish_reasons': ['max_output_tokens'],
      'gen_ai.usage.input_tokens': 12,
      'gen_ai.usage.output_tokens': 50,
    });

    exporter.reset();
    await (await post('/v1/responses', { model: 'gpt-5', input: 'Hi', stream: true })).text();
    span = await clientSpan();
    expect(span.attributes).toMatchObject({
      'gen_ai.response.id': 'resp_1',
      'gen_ai.response.finish_reasons': ['completed'],
      'gen_ai.usage.input_tokens': 30,
      'gen_ai.usage.output_tokens': 6,
      'gen_ai.usage.reasoning.output_tokens': 2,
    });
  });

  test('OpenAI Embeddings', async () => {
    const { clientSpan } = await boot();

    await (
      await post('/v1/embeddings', { model: 'text-embedding-3-small', input: 'x', dimensions: 256 })
    ).json();

    const span = await clientSpan();

    expect(span.name).toBe('embeddings text-embedding-3-small');
    expect(span.attributes).toMatchObject({
      'gen_ai.operation.name': 'embeddings',
      'gen_ai.embeddings.dimension.count': 256,
      'gen_ai.usage.input_tokens': 5,
    });
  });

  test('Gemini generateContent (model from the path) and streamGenerateContent over SSE', async () => {
    const { clientSpan, exporter } = await boot();

    await (
      await post('/v1beta/models/gemini-2.5-flash:generateContent', {
        contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
        generationConfig: { maxOutputTokens: 100, topK: 3, temperature: 1 },
      })
    ).json();

    let span = await clientSpan();

    expect(span.name).toBe('generate_content gemini-2.5-flash');
    expect(span.attributes).toMatchObject({
      'gen_ai.operation.name': 'generate_content',
      'gen_ai.provider.name': 'gcp.gen_ai',
      'gen_ai.request.model': 'gemini-2.5-flash',
      'gen_ai.request.max_tokens': 100,
      'gen_ai.request.top_k': 3,
      'gen_ai.response.id': 'g1',
      'gen_ai.response.model': 'gemini-2.5-flash-001',
      'gen_ai.response.finish_reasons': ['STOP'],
      'gen_ai.usage.input_tokens': 8,
      // Reasoning tokens are output tokens.
      'gen_ai.usage.output_tokens': 5,
      'gen_ai.usage.reasoning.output_tokens': 3,
    });

    exporter.reset();
    await (
      await post('/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse', { contents: [] })
    ).text();
    span = await clientSpan();
    expect(span.attributes).toMatchObject({
      'gen_ai.request.stream': true,
      'gen_ai.response.id': 'g2',
      'gen_ai.response.finish_reasons': ['STOP'],
      'gen_ai.usage.input_tokens': 8,
      'gen_ai.usage.output_tokens': 4,
    });
  });
});
