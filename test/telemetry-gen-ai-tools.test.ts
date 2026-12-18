// Tool arguments and results in every shape providers send them: JSON text with a BOM or
// NBSP, legacy function calling, JSON text nested in Gemini and MCP results; secret keys inside
// are redacted. Also: Responses input items that aren't messages, and cut values.
import { describe, expect, test } from 'bun:test';
import { anthropicMessages } from '../packages/telemetry/src/gen-ai/apis/anthropic-messages';
import { gemini } from '../packages/telemetry/src/gen-ai/apis/gemini';
import { openaiChat } from '../packages/telemetry/src/gen-ai/apis/openai-chat';
import { openaiResponses } from '../packages/telemetry/src/gen-ai/apis/openai-responses';
import { GenAiRecord } from '../packages/telemetry/src/gen-ai/gen-ai-record';
import { bounded } from '../packages/telemetry/src/gen-ai/utils/call-helpers';
import { clipContent } from '../packages/telemetry/src/gen-ai/utils/clip-content';

const clip = (value: unknown[]): string => clipContent(value, 8192) ?? '';
const SECRET = JSON.stringify({ api_key: 'k-123', rows: 2 });

/** No secret value, the rest kept. */
function expectRedacted(json: string): void {
  expect(json).not.toContain('k-123');
  expect(json).toContain('"rows":2');
}

describe('JSON text with leading space marks', () => {
  test('a BOM-prefixed OpenAI tool message and an NBSP-prefixed Anthropic text block', () => {
    const openai = openaiChat.request(
      { model: 'm', messages: [{ role: 'tool', tool_call_id: 't', content: `﻿${SECRET}` }] },
      true,
    ).input!;
    const anthropic = anthropicMessages.request(
      {
        model: 'm',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 't',
                content: [{ type: 'text', text: `  ${SECRET}` }],
              },
            ],
          },
        ],
      },
      true,
    ).input!;

    expectRedacted(clip(openai));
    expectRedacted(clip(anthropic));
  });
});

describe('legacy OpenAI function calling', () => {
  test('function_call and role function become a tool call and its result', () => {
    const input = openaiChat.request(
      {
        model: 'm',
        messages: [
          {
            role: 'assistant',
            content: null,
            function_call: { name: 'lookup', arguments: JSON.stringify({ password: 'hunter2' }) },
          },
          { role: 'function', name: 'lookup', content: SECRET },
        ],
      },
      true,
    ).input!;
    const json = clip(input);
    const [call, result] = JSON.parse(json);

    expect(json).not.toContain('hunter2');
    expect(call.parts[0]).toEqual({
      type: 'tool_call',
      name: 'lookup',
      arguments: { password: '[redacted]' },
    });
    expect(result.parts[0]).toMatchObject({ type: 'tool_call_response', name: 'lookup' });
    expectRedacted(json);
  });
});

describe('JSON text nested in tool values', () => {
  test('Gemini functionResponse.response.output and MCP content[].text', () => {
    const geminiInput = gemini.request(
      {
        contents: [
          {
            role: 'user',
            parts: [{ functionResponse: { name: 'f', response: { output: SECRET } } }],
          },
        ],
      },
      true,
    ).input!;
    const mcp = [
      {
        role: 'tool',
        parts: [
          {
            type: 'tool_call_response',
            response: { content: [{ type: 'text', text: SECRET }], isError: false },
          },
        ],
      },
    ];

    expectRedacted(clip(geminiInput));
    expectRedacted(clip(mcp));
  });

  test('short JSON text inside a tool value is walked too', () => {
    const json = clip([
      {
        role: 'tool',
        parts: [{ type: 'tool_call_response', response: { note: '{"token":"t"}' } }],
      },
    ]);

    expect(json).toContain('"token":"[redacted]"');
  });
});

describe('Responses input items', () => {
  test('reasoning and MCP items are left out, not made empty user messages', () => {
    const input = openaiResponses.request(
      {
        model: 'm',
        input: [
          { role: 'user', content: 'hi' },
          { type: 'reasoning', summary: [] },
          { type: 'mcp_call', name: 'x' },
          { type: 'custom_tool_call', name: 'y' },
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'yo' }] },
        ],
      },
      true,
    ).input!;

    // The custom tool call is kept as a tool call (see telemetry-gen-ai-edge-cases).
    expect(input.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']);
  });
});

describe('depth limit and odd keys', () => {
  test('JSON text past the depth limit inside a tool value is replaced, not shown', () => {
    let nested: unknown = '{"password":"hunter2"}';

    for (let i = 0; i < 20; i++) nested = { a: nested };

    const deepObject = clip([
      { role: 'tool', parts: [{ type: 'tool_call_response', response: nested }] },
    ]);

    let text = '{"password":"hunter2"}';

    for (let i = 0; i < 20; i++) text = JSON.stringify({ a: text });

    const deepText = clip([{ role: 'tool', parts: [{ type: 'tool_call', arguments: text }] }]);

    for (const json of [deepObject, deepText]) {
      expect(json).not.toContain('hunter2');
      expect(json).toContain('…');
    }
  });

  test('a __proto__ key is kept as a key', () => {
    const json = clip([
      {
        role: 'tool',
        parts: [{ type: 'tool_call', arguments: '{"__proto__":{"x":1},"y":2}' }],
      },
    ]);

    expect(JSON.parse(json)[0].parts[0].arguments).toEqual(
      JSON.parse('{"__proto__":{"x":1},"y":2}'),
    );
  });
});

test('streamed legacy function_call and custom tool calls are recorded', () => {
  const record = new GenAiRecord(8192);
  const chunk = (delta: unknown) =>
    openaiChat.event(undefined, { choices: [{ index: 0, delta }] }, record);

  expect(chunk({ function_call: { name: 'lookup', arguments: '{"q":' } })).toBe(true);
  chunk({ function_call: { arguments: '"x"}' } });

  expect(record.outputMessages()).toEqual([
    { role: 'assistant', parts: [{ type: 'tool_call', name: 'lookup', arguments: '{"q":"x"}' }] },
  ]);

  const input = openaiChat.request(
    {
      model: 'm',
      messages: [
        {
          role: 'assistant',
          tool_calls: [{ id: 'c', type: 'custom', custom: { name: 'grep', input: 'needle' } }],
        },
        { role: 'function', name: 'lookup', content: 'ok' },
      ],
    },
    true,
  ).input!;

  expect(input[0]!.parts[0]).toEqual({
    type: 'tool_call',
    id: 'c',
    name: 'grep',
    arguments: 'needle',
  });
  expect(input[1]!.role).toBe('tool');
});

test('bounded() takes non-string list items', () => {
  expect(bounded({ list: [1, true, 'x'] as unknown as string[] }).list).toEqual(['1', 'true', 'x']);
});

test('values cut to 256 characters never split a surrogate pair', () => {
  const out = bounded({
    'gen_ai.request.model': `${'m'.repeat(255)}😀`,
    list: [`${'x'.repeat(255)}😀`],
  });

  expect(out['gen_ai.request.model']).toBe('m'.repeat(255));
  expect(out.list).toEqual(['x'.repeat(255)]);
});
