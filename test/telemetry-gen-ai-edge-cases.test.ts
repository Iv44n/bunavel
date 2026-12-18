// Captured LLM content at its edges: tool values JSON-encoded twice, the size bound with
// costly short strings and the depth limit, streamed tool calls with a negative index,
// Responses custom tool calls, and a stream event no reader can take.
import { afterEach, describe, expect, test } from 'bun:test';
import { anthropicMessages } from '../packages/telemetry/src/gen-ai/apis/anthropic-messages';
import { openaiChat } from '../packages/telemetry/src/gen-ai/apis/openai-chat';
import { openaiResponses } from '../packages/telemetry/src/gen-ai/apis/openai-responses';
import { GenAiRecord } from '../packages/telemetry/src/gen-ai/gen-ai-record';
import { clipContent } from '../packages/telemetry/src/gen-ai/utils/clip-content';
import { sse } from './fixtures/fake-llm-server';
import { boot, closeApps, post } from './fixtures/gen-ai-app';

const toolCall = (args: unknown, max = 8192): string =>
  clipContent([{ role: 'assistant', parts: [{ type: 'tool_call', arguments: args }] }], max) ?? '';

afterEach(closeApps);

describe('tool values JSON-encoded twice', () => {
  test('a JSON string holding JSON is walked, its secret keys redacted', () => {
    const once = JSON.stringify({ password: 'hunter2', rows: 2 });
    const json = toolCall(JSON.stringify(once));

    expect(json).not.toContain('hunter2');
    expect(JSON.parse(json)[0].parts[0].arguments).toEqual({ password: '[redacted]', rows: 2 });
  });

  test('a short one, a tool result, and one encoded three times', () => {
    const short = JSON.stringify(JSON.stringify({ token: 't' }));
    const thrice = JSON.stringify(JSON.stringify(JSON.stringify({ api_key: 'k-123', n: 1 })));
    const json = clipContent(
      [
        { role: 'assistant', parts: [{ type: 'tool_call', arguments: { a: short, b: thrice } }] },
        { role: 'tool', parts: [{ type: 'tool_call_response', response: short }] },
      ],
      8192,
    )!;

    expect(json).not.toContain('"t"');
    expect(json).not.toContain('k-123');
    expect(json).toContain('"n":1');
  });

  test('a quoted plain string stays the text it was', () => {
    expect(JSON.parse(toolCall('"hello"'))[0].parts[0].arguments).toBe('"hello"');
  });

  test('each layer counts toward the depth limit', () => {
    let text = JSON.stringify({ password: 'hunter2' });

    for (let i = 0; i < 20; i++) text = JSON.stringify(text);

    const json = toolCall(text);

    expect(json).not.toContain('hunter2');
    expect(json).toContain('…');
  });
});

describe('size bound', () => {
  const CONTROL = '\u0001'.repeat(64);

  test('short strings of escaped characters stay within maxLength + 256', () => {
    for (let max = 1; max < 400; max += 3) {
      for (const args of [[CONTROL, CONTROL, CONTROL], { a: 'y'.repeat(300), b: [CONTROL] }]) {
        const json = toolCall(args, max);

        if (json === '') continue;

        expect(json.length).toBeLessThanOrEqual(max + 256);
        expect(() => JSON.parse(json)).not.toThrow();
      }
    }
  });

  test('many values cut at the depth limit stay within maxLength + 256', () => {
    // The tool value sits 4 levels below the root: 12 more arrays put its items at 16.
    let deep: unknown = Array.from({ length: 5000 }, () => ({}));

    for (let i = 0; i < 11; i++) deep = [deep];

    const json = toolCall(deep);

    expect(json).toContain('…');
    expect(json.length).toBeLessThanOrEqual(8192 + 256);
  });
});

describe('streamed tool calls with a negative index', () => {
  test('OpenAI Chat: ignored, and kept apart from a legacy function call', () => {
    const record = new GenAiRecord(8192);
    const chunk = (delta: unknown) =>
      openaiChat.event(undefined, { choices: [{ index: 0, delta }] }, record);

    chunk({ function_call: { name: 'legacy', arguments: '{}' } });
    chunk({ tool_calls: [{ index: -1, id: 'bad', function: { name: 'evil', arguments: 'x' } }] });
    chunk({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'ok', arguments: '{}' } }] });

    expect(record.outputMessages()).toEqual([
      {
        role: 'assistant',
        parts: [
          { type: 'tool_call', id: undefined, name: 'legacy', arguments: '{}' },
          { type: 'tool_call', id: 'c1', name: 'ok', arguments: '{}' },
        ],
      },
    ]);
  });

  test('Anthropic Messages: ignored', () => {
    const record = new GenAiRecord(8192);

    anthropicMessages.event(
      'content_block_start',
      {
        type: 'content_block_start',
        index: -3,
        content_block: { type: 'tool_use', id: 'bad', name: 'evil' },
      },
      record,
    );
    anthropicMessages.event(
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: -3,
        delta: { type: 'input_json_delta', partial_json: '{"x":1}' },
      },
      record,
    );

    expect(record.outputMessages()).toBe(undefined);
  });
});

describe('Responses custom tool calls', () => {
  test('input items: the call (name and input) and its output', () => {
    const input = openaiResponses.request(
      {
        model: 'm',
        input: [
          { type: 'custom_tool_call', call_id: 'c1', name: 'grep', input: 'needle' },
          { type: 'custom_tool_call_output', call_id: 'c1', output: 'found' },
        ],
      },
      true,
    ).input!;

    expect(input).toEqual([
      {
        role: 'assistant',
        parts: [{ type: 'tool_call', id: 'c1', name: 'grep', arguments: 'needle' }],
      },
      { role: 'tool', parts: [{ type: 'tool_call_response', id: 'c1', response: 'found' }] },
    ]);
  });

  test('output items, and the streamed input delta counts as output', () => {
    const record = new GenAiRecord(8192);

    openaiResponses.response(
      {
        id: 'r',
        status: 'completed',
        output: [{ type: 'custom_tool_call', call_id: 'c2', name: 'sh', input: 'ls -la' }],
      },
      record,
    );

    expect(record.outputMessages()).toEqual([
      {
        role: 'assistant',
        parts: [{ type: 'tool_call', id: 'c2', name: 'sh', arguments: 'ls -la' }],
      },
    ]);
    expect(
      openaiResponses.event(
        'response.custom_tool_call_input.delta',
        { type: 'response.custom_tool_call_input.delta', delta: 'ls' },
        new GenAiRecord(0),
      ),
    ).toBe(true);
  });
});

test('a stream event the reader throws on is skipped; the call and the span go on', async () => {
  // Function-call arguments 100k levels deep parse, but can't be serialized again.
  const n = 100_000;
  const deepArgs = `{"name":"f","args":${'{"a":'.repeat(n)}1${'}'.repeat(n)}}`;
  const parts = (p: string) => `{"candidates":[{"content":{"parts":[${p}]}}]}`;
  const body =
    sse([{ data: parts('{"text":"Hi"}') }]) +
    `data: ${parts(`{"functionCall":${deepArgs}}`)}\n\n` +
    sse([
      {
        data: {
          candidates: [{ content: { parts: [{ text: '!' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
        },
      },
    ]);
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    // One chunk: an event left unread after the throw would be lost.
    fetch: () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
  });

  try {
    const { clientSpan } = await boot({ captureContent: true });
    const res = await post(
      `http://127.0.0.1:${server.port}`,
      '/v1beta/models/gemini-x:streamGenerateContent?alt=sse',
      { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
    );

    expect(await res.text()).toBe(body);

    const span = await clientSpan();

    expect(span.name).toBe('generate_content gemini-x');
    expect(span.attributes['gen_ai.usage.input_tokens']).toBe(3);
    expect(span.attributes['gen_ai.usage.output_tokens']).toBe(2);
    expect(span.attributes['gen_ai.response.finish_reasons']).toEqual(['STOP']);
    expect(JSON.parse(span.attributes['gen_ai.output.messages'] as string)).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'Hi!' }] },
    ]);
  } finally {
    server.stop(true);
  }
});
