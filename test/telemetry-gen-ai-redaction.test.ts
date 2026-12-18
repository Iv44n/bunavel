// Captured LLM content, the harder cases: tool arguments and results given as JSON text,
// escape-heavy text, and streamed choices and tool calls.
import { describe, expect, test } from 'bun:test';
import { anthropicMessages } from '../packages/telemetry/src/gen-ai/apis/anthropic-messages';
import { openaiChat } from '../packages/telemetry/src/gen-ai/apis/openai-chat';
import { openaiResponses } from '../packages/telemetry/src/gen-ai/apis/openai-responses';
import { GenAiRecord } from '../packages/telemetry/src/gen-ai/gen-ai-record';
import { clipContent } from '../packages/telemetry/src/gen-ai/utils/clip-content';

const OVER = 300;
const clip = (value: unknown[], max: number): string => clipContent(value, max) ?? '';
const text = (content: string) => [{ role: 'user', parts: [{ type: 'text', content }] }];

describe('tool arguments and results as JSON text', () => {
  test('a secret key reached only after the first pass stopped is still redacted', () => {
    const json = clip(
      [
        {
          role: 'assistant',
          parts: [
            {
              type: 'tool_call',
              arguments: {
                filler: 'x'.repeat(7800),
                nested: { ['\u0001'.repeat(60)]: '\u0002'.repeat(60), password: 'hunter2' },
              },
            },
          ],
        },
      ],
      8192,
    );

    expect(json).not.toContain('hunter2');
  });

  test('tool results given as text blocks of JSON: Anthropic, OpenAI, Responses', () => {
    const secret = JSON.stringify({ api_key: 'k-123', rows: 2 });
    const anthropic = anthropicMessages.request(
      {
        model: 'm',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: secret }] },
            ],
          },
        ],
      },
      true,
    ).input!;
    const openai = openaiChat.request(
      {
        model: 'm',
        messages: [{ role: 'tool', tool_call_id: 't', content: [{ type: 'text', text: secret }] }],
      },
      true,
    ).input!;
    const responses = openaiResponses.request(
      {
        model: 'm',
        input: [
          {
            type: 'function_call_output',
            call_id: 't',
            output: [{ type: 'input_text', text: secret }],
          },
        ],
      },
      true,
    ).input!;

    for (const input of [anthropic, openai, responses]) {
      const json = clip(input, 8192);

      expect(json).not.toContain('k-123');
      expect(json).toContain('"rows":2');
    }
  });

  test('OpenAI tool_calls arguments and a tool message: secret keys inside are redacted', () => {
    const { input } = openaiChat.request(
      {
        model: 'gpt-4o',
        messages: [
          {
            role: 'assistant',
            tool_calls: [
              {
                id: 'c1',
                function: {
                  name: 'connect',
                  arguments: JSON.stringify({ password: 'hunter2', db: { api_key: 'k-123' } }),
                },
              },
            ],
          },
          { role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ token: 't0k', rows: 2 }) },
        ],
      },
      true,
    );
    const json = clip(input!, 8192);

    for (const secret of ['hunter2', 'k-123', 't0k']) expect(json).not.toContain(secret);

    const [call, result] = JSON.parse(json);

    expect(call.parts[0].arguments).toEqual({
      password: '[redacted]',
      db: { api_key: '[redacted]' },
    });
    expect(result.parts[0].response).toEqual({ token: '[redacted]', rows: 2 });
  });

  test('streamed arguments cut short (not JSON): secret pairs redacted as text', () => {
    const record = new GenAiRecord(8192);

    record.appendTool(0, 'c1', 'connect', '{"password": "hunter2", "q": "x');

    const json = clip(record.outputMessages()!, 8192);

    expect(json).not.toContain('hunter2');
  });
});

describe('length', () => {
  test('escape-heavy text keeps what fits', () => {
    const json = clip(text('\n'.repeat(3000)), 1000);
    const content = JSON.parse(json)[0].parts[0].content as string;

    expect(json.length).toBeLessThanOrEqual(1000 + OVER);
    // Each newline is 2 JSON characters: about half the budget, less the structure.
    expect(content.length).toBeGreaterThan(400);
  });

  test('many short control-character or lone-surrogate keys and values stay bounded', () => {
    const control = Object.fromEntries(
      Array.from({ length: 2000 }, (_, i) => [`\u0001${i}\u0002`.repeat(5), '\u0003'.repeat(60)]),
    );
    const surrogate = Object.fromEntries(
      Array.from({ length: 2000 }, (_, i) => [`\ud800${i}`, '\udc00'.repeat(60)]),
    );

    for (const extra of [control, surrogate])
      for (const max of [256, 1000]) {
        const json = clip([{ role: 'user', parts: [{ type: 'x', ...extra }] }], max);

        expect(json.length).toBeLessThanOrEqual(max + OVER);
      }
  });
});

test('a large flat object past the budget is not walked to its end', () => {
  const flat = Object.fromEntries(Array.from({ length: 300_000 }, (_, i) => [`k${i}`, i]));
  const t0 = performance.now();
  const json = clip([{ role: 'tool', parts: [{ type: 'x', ...flat }] }], 1000);

  expect(json.length).toBeLessThanOrEqual(1000 + OVER);
  expect(performance.now() - t0).toBeLessThan(150);
});

describe('streamed choices and tool calls', () => {
  test('n > 1: one output message per choice, tool calls kept apart', () => {
    const record = new GenAiRecord(8192);
    const chunk = (choices: unknown[]) => openaiChat.event(undefined, { choices }, record);

    chunk([
      { index: 0, delta: { content: 'A1 ' } },
      { index: 1, delta: { content: 'B1 ' } },
    ]);
    chunk([
      {
        index: 1,
        delta: { tool_calls: [{ index: 0, id: 't', function: { name: 'f', arguments: '{}' } }] },
      },
      { index: 0, delta: { content: 'A2' }, finish_reason: 'stop' },
    ]);
    chunk([{ index: 1, delta: {}, finish_reason: 'tool_calls' }]);

    expect(record.outputMessages()).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'A1 A2' }] },
      {
        role: 'assistant',
        parts: [
          { type: 'text', content: 'B1 ' },
          { type: 'tool_call', id: 't', name: 'f', arguments: '{}' },
        ],
      },
    ]);
    expect(record.attributes()['gen_ai.response.finish_reasons']).toEqual(['stop', 'tool_calls']);
  });

  test('a choice index out of range is ignored, not mixed into choice 0', () => {
    const record = new GenAiRecord(8192);

    openaiChat.event(undefined, { choices: [{ index: 0, delta: { content: 'ok' } }] }, record);
    openaiChat.event(
      undefined,
      {
        choices: [
          { index: -1, delta: { content: 'X' }, finish_reason: 'bad' },
          { index: 1e9, delta: { content: 'Y' }, finish_reason: 'bad' },
          { index: 0, delta: {}, finish_reason: 'stop' },
        ],
      },
      record,
    );

    expect(record.outputMessages()).toEqual([
      { role: 'assistant', parts: [{ type: 'text', content: 'ok' }] },
    ]);
    expect(record.attributes()['gen_ai.response.finish_reasons']).toEqual(['stop']);
  });

  test('past 128 tool calls, ones held still take their arguments; ids and names are bounded', () => {
    const record = new GenAiRecord(8192);

    for (let i = 0; i < 200; i++) record.appendTool(i, `id${i}`, 'n'.repeat(1000), '{"a":');

    record.appendTool(0, undefined, undefined, '1}');

    const parts = record.outputMessages()![0]!.parts;

    expect(parts).toHaveLength(128);
    expect(parts[0]).toMatchObject({ id: 'id0', arguments: '{"a":1}' });
    expect((parts[0]!.name as string).length).toBe(256);
  });
});
