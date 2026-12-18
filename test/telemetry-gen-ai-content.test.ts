// Captured LLM content: valid JSON within the length (syntax included), the logger's
// credential patterns redacted, values under secret keys in tool arguments redacted.
import { describe, expect, test } from 'bun:test';
import { clipContent } from '../packages/telemetry/src/gen-ai/utils/clip-content';

/** How far past maxLength an attribute may go, as documented. */
const OVER = 256;

const clip = (value: unknown[], max: number): string => clipContent(value, max) ?? '';
const text = (content: string) => [{ role: 'user', parts: [{ type: 'text', content }] }];

describe('credentials', () => {
  test("message text gets the logger's credential patterns redacted, the rest as is", () => {
    const json = clip(
      text(
        `my key is sk-ant-api03-${'a'.repeat(30)} and the db is postgres://admin:hunter2@db.internal/app, call Ann`,
      ),
      8192,
    );

    expect(json).not.toContain('sk-ant-api03');
    expect(json).not.toContain('hunter2');
    expect(json).toContain('call Ann');
  });

  test('values under secret keys in tool arguments and results are redacted whole', () => {
    const json = clip(
      [
        {
          role: 'assistant',
          parts: [
            {
              type: 'tool_call',
              name: 'connect',
              arguments: {
                password: 'hunter2',
                api_key: 'abc123',
                db: { secret: 's3', token: 't0k' },
              },
            },
            { type: 'tool_call_response', response: { apiKey: 'k', rows: 3 } },
          ],
        },
      ],
      8192,
    );

    for (const secret of ['hunter2', 'abc123', '"s3"', 't0k', '"k"'])
      expect(json).not.toContain(secret);

    const [m] = JSON.parse(json);

    expect(m.parts[0].arguments).toEqual({
      password: '[redacted]',
      api_key: '[redacted]',
      db: { secret: '[redacted]', token: '[redacted]' },
    });
    expect(m.parts[1].response).toEqual({ apiKey: '[redacted]', rows: 3 });
  });

  test('a long key is left out; a short credential-shaped key is redacted', () => {
    const json = clip(
      [
        {
          role: 'user',
          parts: [{ type: 'x', ['k'.repeat(50_000)]: 1, sk_live_abcdefghijklmn: 2 }],
        },
      ],
      1000,
    );

    expect(json.length).toBeLessThan(1000 + OVER);
    expect(json).not.toContain('kkkk');
    expect(json).not.toContain('sk_live_abcdefghijklmn');
  });
});

describe('length and shape', () => {
  test('stays within maxLength plus a constant, syntax included', () => {
    const cases: unknown[][] = [
      [{ role: 'user', parts: Array.from({ length: 100_000 }, () => '') }],
      [{ role: 'user', parts: Array.from({ length: 100_000 }, () => ({})) }],
      [{ role: 'user', parts: Array.from({ length: 100_000 }, () => 0) }],
      Array.from({ length: 50_000 }, () => ({
        role: 'user',
        parts: [{ type: 'text', content: 'hi' }],
      })),
      text('"\\\n\u0001'.repeat(5000)),
    ];

    for (const value of cases)
      for (const max of [256, 1000, 8192]) {
        const json = clip(value, max);

        expect(json.length).toBeLessThanOrEqual(max + OVER);
        expect(() => JSON.parse(json)).not.toThrow();
      }
  });

  test('short fields such as role are never cut; a message whose parts did not fit is left out', () => {
    const messages = [
      { role: 'user', parts: [{ type: 'text', content: 'q'.repeat(100) }] },
      {
        role: 'assistant',
        parts: [{ type: 'text', content: 'r'.repeat(100) }],
        name: 'helper',
      },
    ];

    for (const budget of [133, 8, 14, 15, 16, 17, 18, 19, 20, 140, 160, 250, 400]) {
      const out = JSON.parse(clip(messages, budget) || '[]') as Array<Record<string, unknown>>;

      for (const m of out) {
        expect(['user', 'assistant']).toContain(m.role as string);
        expect((m.parts as unknown[]).length).toBeGreaterThan(0);

        if (m.role === 'assistant') expect(m.name).toBe('helper');
      }
    }

    expect(JSON.parse(clip(messages, 133))).toHaveLength(1);
  });

  test('nothing that fits: undefined, not "[]"', () => {
    expect(
      clipContent([{ role: 'user', parts: [{ type: 'text', content: 'x'.repeat(500) }] }], 5),
    ).toBe(undefined);
  });

  test('no surrogate pair is split', () => {
    const json = clip(text('😀'.repeat(300)), 256);

    expect(JSON.parse(json)[0].parts[0].content).not.toMatch(/[\uD800-\uDBFF]…$/);
  });

  test('a huge prompt is not copied whole', () => {
    const t0 = performance.now();
    const json = clip(text('z y '.repeat(1024 * 1024)), 8192);

    expect(json.length).toBeLessThan(8192 + OVER);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});
