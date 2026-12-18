// LLM calls with the other tracing options: collapse never folds them (each is a fetch that sent
// trace context), and skip rules see the fetch span as it starts (`POST`, `url.full`), not the
// `chat <model>` name or gen_ai.* attributes it gets after.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { SpanKind, trace } from 'bunavel/telemetry';
import { startFakeLlm, type FakeLlm } from './fixtures/fake-llm-server';
import { boot, closeApps, post } from './fixtures/gen-ai-app';

let llm: FakeLlm;

beforeAll(() => {
  llm = startFakeLlm();
});

afterAll(() => llm.stop());
afterEach(closeApps);

const RUNS = 6;

describe('LLM calls and collapse', () => {
  test('a loop of identical calls under one parent exports every span whole', async () => {
    const { exporter, telemetry } = await boot(true, undefined, { collapse: { keep: 2 } });

    await trace.startActiveSpan('handler', async () => {
      for (let i = 0; i < RUNS; i++) {
        const json = await post(llm.base, '/v1/messages', {
          model: 'claude-sonnet-4-5',
          messages: [],
        });

        await json.json();

        const stream = await post(llm.base, '/v1/messages', {
          model: 'claude-sonnet-4-5',
          stream: true,
          messages: [],
        });

        await stream.text();
      }
    });

    const clients = () => exporter.spans.filter((s) => s.kind === SpanKind.CLIENT);

    for (let i = 0; i < 100 && clients().length < RUNS * 2; i++) {
      await telemetry.forceFlush();
      await Bun.sleep(10);
    }

    const spans = clients();
    const streamed = spans.filter((s) => s.attributes['gen_ai.request.stream'] === true);
    const whole = spans.filter((s) => s.attributes['gen_ai.request.stream'] === undefined);

    expect(spans).toHaveLength(RUNS * 2);
    expect(spans.every((s) => s.name === 'chat claude-sonnet-4-5')).toBe(true);
    expect(spans.every((s) => s.attributes['bunavel.collapsed.count'] === undefined)).toBe(true);
    expect(streamed).toHaveLength(RUNS);
    expect(whole).toHaveLength(RUNS);

    for (const s of streamed)
      expect(s.attributes).toMatchObject({
        'gen_ai.usage.input_tokens': 25,
        'gen_ai.usage.output_tokens': 7,
      });

    for (const s of whole)
      expect(s.attributes).toMatchObject({
        'gen_ai.usage.input_tokens': 15,
        'gen_ai.usage.output_tokens': 4,
      });

    expect(telemetry.stats.collapsed).toBe(0);
  });
});

describe('LLM calls and skip rules', () => {
  const call = async () => {
    const res = await post(llm.base, '/v1/messages', { model: 'claude-sonnet-4-5', messages: [] });

    await res.json();
  };

  test('a rule on url.full skips the call', async () => {
    const { exporter, telemetry } = await boot(true, undefined, {
      skip: { attributes: { 'url.full': `${llm.base}/v1/messages` } },
    });

    await call();
    await telemetry.forceFlush();

    expect(exporter.spans.filter((s) => s.kind === SpanKind.CLIENT)).toHaveLength(0);
    expect(telemetry.stats.skipped).toBe(1);
  });

  test('a rule on the `chat <model>` name does not: rules run before the span is renamed', async () => {
    const { clientSpan, telemetry } = await boot(true, undefined, { skip: { name: /^chat / } });

    await call();

    expect((await clientSpan()).name).toBe('chat claude-sonnet-4-5');
    expect(telemetry.stats.skipped).toBe(0);
  });
});
