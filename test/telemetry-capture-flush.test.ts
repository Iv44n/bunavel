// Telemetry's flush and shutdown with async capture hooks: they wait for none (one export
// budget, as without capture), and a span whose hook is still running when the processor
// closes is dropped and counted once, however shutdown goes. A shared exporter gets nothing
// after its shutdown.
import { afterEach, describe, expect, test } from 'bun:test';
import type { SpanExporter } from '../packages/telemetry/src/interfaces/span-exporter.interface';
import { SpanKind } from '../packages/telemetry/src/interfaces/span-data.interface';
import { Telemetry } from '../packages/telemetry/src/telemetry';
import { resolveOptions } from '../packages/telemetry/src/utils/resolve-options';

const created: Telemetry[] = [];
const timers: Array<ReturnType<typeof setTimeout>> = [];

afterEach(async () => {
  for (const timer of timers.splice(0)) clearTimeout(timer);

  await Promise.all(created.splice(0).map((t) => t.shutdown(50).catch(() => {})));
});

function make(exporter: SpanExporter, exportTimeoutMillis = 30_000): Telemetry {
  const t = new Telemetry(
    resolveOptions({
      tracing: { exporter, batch: { exportTimeoutMillis }, openTelemetryApi: false },
      metrics: false,
    }),
  );

  created.push(t);

  return t;
}

/** A collector that never answers, abort or not. */
const stuck: SpanExporter = { export: () => new Promise(() => {}) };

/** A collector that records what it got, and whether it got anything after its shutdown. */
function recording(shutdown?: () => Promise<void>) {
  const names: string[] = [];
  const state = { closed: false, lateExports: 0 };
  const exporter: SpanExporter = {
    export: async (spans) => {
      if (state.closed) state.lateExports++;

      names.push(...spans.map((s) => s.name));

      return { ok: true };
    },
    shutdown: async () => {
      await shutdown?.();
      state.closed = true;
    },
  };

  return { exporter, names, state };
}

/** A span whose end waits on a capture hook for `ms` (cleared after the test). */
function hang(t: Telemetry, ms: number, name = 'hung'): void {
  const span = t.tracer!.startSpan(name, SpanKind.SERVER, undefined);
  const wait = new Promise<void>((resolve) => timers.push(setTimeout(resolve, ms)));

  t.tracer!.defer(wait, span, () => span.end());
}

async function timed(fn: () => Promise<void>): Promise<number> {
  const started = performance.now();

  await fn();

  return performance.now() - started;
}

describe('flush and shutdown wait for no hook', () => {
  test('shutdown() takes one export budget with a stuck exporter, hook or not', async () => {
    const plain = make(stuck, 300);

    plain.tracer!.startSpan('s', SpanKind.SERVER, undefined).end();
    expect(await timed(() => plain.shutdown())).toBeLessThan(450);

    const hooked = make(stuck, 300);

    hooked.tracer!.startSpan('s', SpanKind.SERVER, undefined).end();
    hang(hooked, 5000);
    expect(await timed(() => hooked.shutdown())).toBeLessThan(450);
  });

  test('forceFlush() exports what has ended; a hooked span goes with a later batch', async () => {
    const { exporter, names } = recording();
    const t = make(exporter);

    t.tracer!.startSpan('ended', SpanKind.SERVER, undefined).end();
    hang(t, 50, 'late');
    expect(await timed(() => t.forceFlush())).toBeLessThan(40);
    expect(names).toEqual(['ended']);
    await Bun.sleep(80);
    await t.forceFlush();
    expect(names).toEqual(['ended', 'late']);
  });
});

describe('a span lost to a running hook counts once', () => {
  test('sequential shutdowns', async () => {
    const t = make(recording().exporter);

    hang(t, 900);
    await t.shutdown(100);
    await t.shutdown(100);
    expect(t.stats.dropped).toBe(1);
  });

  test('concurrent shutdowns', async () => {
    const t = make(recording().exporter);

    hang(t, 900);
    await Promise.all([t.shutdown(100), t.shutdown(100)]);
    expect(t.stats.dropped).toBe(1);
  });

  test('a hook settling while the exporter shuts down slowly', async () => {
    const { exporter, state } = recording(() => Bun.sleep(300));
    const t = make(exporter);

    hang(t, 150);
    await t.shutdown(100);
    expect(t.stats.dropped).toBe(1);
    expect(state.lateExports).toBe(0);
  });

  test('an exporter whose shutdown throws', async () => {
    const t = make({ ...recording().exporter, shutdown: () => Promise.reject(new Error('no')) });

    hang(t, 900);
    await t.shutdown(100).catch(() => {});
    expect(t.stats.dropped).toBe(1);
  });

  test('a hook that ended its span itself is exported, not dropped', async () => {
    const { exporter, names } = recording();
    const t = make(exporter);
    const span = t.tracer!.startSpan('self', SpanKind.SERVER, undefined);

    t.tracer!.defer(
      new Promise<void>((resolve) => timers.push(setTimeout(resolve, 900))),
      span,
      () => span.end(),
    );
    span.end();
    await t.shutdown(100);
    expect(names).toEqual(['self']);
    expect(t.stats).toMatchObject({ exported: 1, dropped: 0 });
  });
});

describe('a shared exporter', () => {
  test('gets no export after its shutdown, even when a hook settles later', async () => {
    const { exporter, state } = recording();
    const t = new Telemetry(
      resolveOptions({
        tracing: { exporter, openTelemetryApi: false },
        metrics: { exporter: exporter as never, prometheus: false },
      }),
    );

    created.push(t);
    hang(t, 100);
    await Promise.all([t.shutdown(30), t.shutdown(1000)]);
    await Bun.sleep(150);
    expect(state.closed).toBe(true);
    expect(state.lateExports).toBe(0);
    expect(t.stats.dropped).toBe(1);
  });
});
