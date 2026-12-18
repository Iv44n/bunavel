// A fake LLM API for the GenAI telemetry tests: provider-shaped JSON and server-sent events for
// Anthropic Messages, OpenAI Chat Completions, Responses and Embeddings, and Gemini, on a local
// port. No real API is called and no key is needed.
export type Json = Record<string, unknown>;

export const sse = (events: Array<{ event?: string; data: unknown }>): string =>
  events
    .map(
      (e) =>
        `${e.event ? `event: ${e.event}\n` : ''}data: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`,
    )
    .join('');

const SSE_HEADERS = { 'content-type': 'text/event-stream' };

export const anthropicEvents = [
  {
    event: 'message_start',
    data: {
      type: 'message_start',
      message: {
        id: 'msg_01',
        model: 'claude-sonnet-4-5-20250929',
        usage: { input_tokens: 20, cache_read_input_tokens: 5, output_tokens: 1 },
      },
    },
  },
  { event: 'ping', data: { type: 'ping' } },
  {
    event: 'content_block_start',
    data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  },
  {
    event: 'content_block_delta',
    data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
  },
  {
    event: 'content_block_delta',
    data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } },
  },
  {
    event: 'message_delta',
    data: {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 7 },
    },
  },
  { event: 'message_stop', data: { type: 'message_stop' } },
];

export interface FakeLlm {
  base: string;
  /** Lets `/slow/...` routes send the rest of their body. */
  release(): void;
  /** Whether the client cancelled the last slow body (the cancel reached the server). */
  cancelled(): boolean;
  stop(): void;
}

/** Starts the fake on a free port of 127.0.0.1. */
export function startFakeLlm(): FakeLlm {
  let release: () => void = () => {};

  let cancelled = false;

  /** `first` now, `rest` once the test calls release(); a cancel is recorded. */
  const slow = (first: string, rest: string, type: string) => {
    const gate = new Promise<void>((resolve) => (release = resolve));
    const encoder = new TextEncoder();

    cancelled = false;

    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode(first));
          await gate;

          if (cancelled) return;

          controller.enqueue(encoder.encode(rest));
          controller.close();
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { 'content-type': type } },
    );
  };

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      const body = (await req.json().catch(() => ({}))) as Json;

      switch (url.pathname) {
        case '/v1/messages':
          if (body.stream) return new Response(sse(anthropicEvents), { headers: SSE_HEADERS });

          return Response.json({
            id: 'msg_02',
            type: 'message',
            model: 'claude-sonnet-4-5-20250929',
            role: 'assistant',
            content: [
              { type: 'text', text: 'Hi there' },
              { type: 'tool_use', id: 'tu_1', name: 'lookup', input: { q: 'x' } },
            ],
            stop_reason: 'tool_use',
            usage: {
              input_tokens: 10,
              cache_creation_input_tokens: 3,
              cache_read_input_tokens: 2,
              output_tokens: 4,
            },
          });
        case '/v1/chat/completions':
          if (body.stream)
            return new Response(
              sse([
                {
                  data: {
                    id: 'c1',
                    model: 'gpt-4o-2024-08-06',
                    choices: [{ index: 0, delta: { role: 'assistant' } }],
                  },
                },
                {
                  data: {
                    id: 'c1',
                    model: 'gpt-4o-2024-08-06',
                    choices: [{ index: 0, delta: { content: 'Yo' } }],
                  },
                },
                { data: { id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } },
                {
                  data: {
                    id: 'c1',
                    choices: [],
                    usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
                  },
                },
                { data: '[DONE]' },
              ]),
              { headers: SSE_HEADERS },
            );

          return Response.json({
            id: 'chatcmpl-1',
            model: 'gpt-4o-2024-08-06',
            service_tier: 'default',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Hello!' },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 9,
              completion_tokens: 3,
              prompt_tokens_details: { cached_tokens: 4 },
              completion_tokens_details: { reasoning_tokens: 1 },
            },
          });
        case '/v1/responses':
          if (body.stream) {
            const done = {
              id: 'resp_1',
              model: 'gpt-5-2025-08-07',
              status: 'completed',
              output: [
                {
                  type: 'message',
                  role: 'assistant',
                  content: [{ type: 'output_text', text: 'Done' }],
                },
              ],
              usage: {
                input_tokens: 30,
                output_tokens: 6,
                output_tokens_details: { reasoning_tokens: 2 },
              },
            };

            return new Response(
              sse([
                {
                  event: 'response.created',
                  data: {
                    type: 'response.created',
                    response: { ...done, status: 'in_progress', output: [], usage: null },
                  },
                },
                {
                  event: 'response.output_text.delta',
                  data: { type: 'response.output_text.delta', delta: 'Done' },
                },
                {
                  event: 'response.completed',
                  data: { type: 'response.completed', response: done },
                },
              ]),
              { headers: SSE_HEADERS },
            );
          }

          return Response.json({
            id: 'resp_2',
            model: 'gpt-5-2025-08-07',
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [],
            usage: { input_tokens: 12, output_tokens: 50 },
          });
        case '/v1/embeddings':
          return Response.json({
            model: 'text-embedding-3-small',
            data: [{ embedding: [0.1, 0.2] }],
            usage: { prompt_tokens: 5, total_tokens: 5 },
          });
        case '/v1beta/models/gemini-2.5-flash:generateContent':
          return Response.json({
            responseId: 'g1',
            modelVersion: 'gemini-2.5-flash-001',
            candidates: [
              {
                index: 0,
                content: { role: 'model', parts: [{ text: 'Bonjour' }] },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2, thoughtsTokenCount: 3 },
          });
        case '/v1beta/models/gemini-2.5-flash:streamGenerateContent':
          return new Response(
            sse([
              {
                data: {
                  responseId: 'g2',
                  modelVersion: 'gemini-2.5-flash-001',
                  candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Bon' }] } }],
                },
              },
              {
                data: {
                  candidates: [
                    {
                      index: 0,
                      content: { role: 'model', parts: [{ text: 'jour' }] },
                      finishReason: 'STOP',
                    },
                  ],
                  usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4 },
                },
              },
            ]),
            { headers: SSE_HEADERS },
          );

        case '/slow/v1/messages':
          // The first events now, the rest only once the test lets them go.
          return slow(
            sse(anthropicEvents.slice(0, 4)),
            sse(anthropicEvents.slice(4)),
            'text/event-stream',
          );
        case '/slow/v1beta/models/gemini-2.5-flash:streamGenerateContent':
          // Without `alt=sse`: a JSON array of chunks, streamed.
          return slow(
            '[{"responseId":"g3","candidates":[{"content":{"parts":[{"text":"a"}]}}]}',
            ',{"usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":1}}]',
            'application/json',
          );

        case '/error/v1/chat/completions':
          return Response.json({ error: { type: 'rate_limit_error' } }, { status: 429 });
        case '/stream-error/v1/messages':
          return new Response(
            sse([
              anthropicEvents[0]!,
              { event: 'error', data: { type: 'error', error: { type: 'overloaded_error' } } },
            ]),
            { headers: SSE_HEADERS },
          );
        case '/custom/generate':
          return Response.json({
            id: 'x1',
            model: 'llama3.1:8b',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 3, completion_tokens: 1 },
          });
        default:
          return new Response('not found', { status: 404 });
      }
    },
  });

  return {
    base: `http://127.0.0.1:${server.port}`,
    release: () => release(),
    cancelled: () => cancelled,
    stop: () => server.stop(true),
  };
}
