// Tool values cut over the capture cap (or never JSON): secret keys in escaped JSON inside the
// text are still redacted, at any escape level, and the result stays within its bound.
import { describe, expect, test } from 'bun:test';
import { anthropicMessages } from '../packages/telemetry/src/gen-ai/apis/anthropic-messages';
import { GenAiRecord } from '../packages/telemetry/src/gen-ai/gen-ai-record';
import { clipContent } from '../packages/telemetry/src/gen-ai/utils/clip-content';

const CAP = 1000;
const SLACK = 256;

/** Streams `json` as Anthropic `input_json_delta` pieces and clips what the record kept. */
function streamed(json: string): string {
  const record = new GenAiRecord(CAP);

  anthropicMessages.event(
    'content_block_start',
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 't1', name: 'run' },
    },
    record,
  );

  for (let i = 0; i < json.length; i += 40)
    anthropicMessages.event(
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: json.slice(i, i + 40) },
      },
      record,
    );

  return clipContent(record.outputMessages() ?? [], CAP) ?? '';
}

const toolText = (args: string, max = CAP): string =>
  clipContent([{ role: 'assistant', parts: [{ type: 'tool_call', arguments: args }] }], max) ?? '';

describe('escaped JSON in tool values over the cap', () => {
  test('streamed arguments cut at the cap: nested and escaped secret keys redacted', () => {
    const json = JSON.stringify({
      headers: { Authorization: 'Bearer abc.def-ghi' },
      env: JSON.stringify({ DB_PASSWORD: 'hunter2' }),
      content: 'x'.repeat(3000),
    });
    const out = streamed(json);

    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('abc.def-ghi');
    expect(out).toContain('DB_PASSWORD');
    expect(out.length).toBeLessThanOrEqual(CAP + SLACK);
    expect(() => JSON.parse(out) as unknown).not.toThrow();
  });

  test('streamed double-encoded arguments over the cap', () => {
    const json = JSON.stringify(
      JSON.stringify({ api_key: 'k-secret-123', deep: JSON.stringify({ password: 'hunter2' }) }) +
        'y'.repeat(3000),
    );
    const out = streamed(json);

    expect(out).not.toContain('k-secret-123');
    expect(out).not.toContain('hunter2');
    expect(out.length).toBeLessThanOrEqual(CAP + SLACK);
  });

  test('NDJSON-ish text holding an escaped JSON string', () => {
    const line = JSON.stringify({ msg: JSON.stringify({ client_secret: 's3cr3t-value', n: 1 }) });
    const out = toolText(`${line}\n${line}\n{"tail":true}`);

    expect(out).not.toContain('s3cr3t-value');
    expect(out).toContain('client_secret');
  });

  test('an escaped value with deeper escaped quotes inside is redacted whole', () => {
    const inner = JSON.stringify({ token: 'ab"cd-secret' });
    const out = toolText(`{"wrap":${JSON.stringify(inner)}, broken`);

    expect(out).not.toContain('cd-secret');
  });

  test('a secret value cut off by the cap is redacted to the cut', () => {
    const json = JSON.stringify({
      filler: 'z'.repeat(CAP - 300),
      env: JSON.stringify({ password: 'p'.repeat(3000) }),
    });
    const out = streamed(json);

    expect(out).not.toContain('pppp');
    expect(out).toContain('password');
    expect(out.length).toBeLessThanOrEqual(CAP + SLACK);
  });

  test('a secret value ending in a backslash does not swallow the next secret key', () => {
    const body = JSON.stringify({ dbpassword: 'C:\\secrets\\', api_key: 'hunter2', note: 'x' });
    const out = toolText(`{"body":${JSON.stringify(body)},"pad":"${'y'.repeat(50)}`, 4000);

    expect(out).not.toContain('secrets');
    expect(out).not.toContain('hunter2');
    expect(out).toContain('api_key');
  });

  test('non-secret escaped pairs are kept', () => {
    const out = toolText(`{"env":${JSON.stringify(JSON.stringify({ user: 'bob' }))}, broken`);

    expect(out).toContain('bob');
  });
});
