// Regressions from the third review: a span's times are converted with the clock offset of
// its start (a re-anchor before export moves nothing), and a deferred job's span isn't ERROR.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import {
  InMemorySpanExporter,
  SpanStatusCode,
  Telemetry,
  TelemetryModule,
  trace,
} from 'bunavel/telemetry';
import { observe } from '../packages/core/src/internal';
import { encodeSpansJson } from '../packages/telemetry/src/export/otlp-span-json';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function traced() {
  const exporter = new InMemorySpanExporter();

  @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter } })] })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();

  return { app, exporter };
}

describe('span times', () => {
  test('a clock step after the start moves neither the start nor the duration', async () => {
    const { app, exporter } = await traced();
    const real = Date.now;
    const before = real();

    try {
      await trace.startActiveSpan('stepped', async () => {
        Date.now = () => real() + 3_600_000;
        await Bun.sleep(1100); // past a re-anchor
      });
      await app.get(Telemetry).forceFlush();
    } finally {
      Date.now = real;
    }

    const s = JSON.parse(encodeSpansJson(exporter.spans, [])).resourceSpans[0].scopeSpans[0]
      .spans[0];
    const startMs = Number(BigInt(s.startTimeUnixNano) / 1_000_000n);
    const durationMs = Number(
      (BigInt(s.endTimeUnixNano) - BigInt(s.startTimeUnixNano)) / 1_000_000n,
    );

    expect(Math.abs(startMs - before)).toBeLessThan(50);
    expect(durationMs).toBeGreaterThanOrEqual(1090);
    expect(durationMs).toBeLessThan(1500);
  });
});

describe('deferred jobs', () => {
  test("a control-flow error ends the job's span without ERROR", async () => {
    const { app, exporter } = await traced();
    const instrumentation = (app as unknown as { container: { instrumentation: never } }).container
      .instrumentation;
    const run = observe(
      instrumentation,
      () => ({ kind: 'consumer' as const, op: 'job' as const, name: 'emails/send', root: true }),
      async () => {
        throw Object.assign(new Error('bullmq:movedToDelayed'), { name: 'DelayedError' });
      },
      undefined,
      () => ({ outcome: 'deferred' as const }),
    );

    await expect(run).rejects.toThrow();
    await app.get(Telemetry).forceFlush();
    const span = exporter.spans.find((s) => s.name.includes('emails/send'))!;

    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
  });
});
