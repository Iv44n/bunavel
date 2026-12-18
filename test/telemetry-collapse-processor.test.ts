// CollapseSpanProcessor on its own (a test clock, spans made by hand): run timing, caps, the
// outbox, and what is never folded.
import { afterEach, describe, expect, test } from 'bun:test';
import { SpanStatusCode, type SpanData } from 'bunavel/telemetry';
import {
  CollapseSpanProcessor,
  type CollapseTiming,
} from '../packages/telemetry/src/export/collapse-span-processor';
import { markLinked, markParent } from '../packages/telemetry/src/trace/propagated';
import { Span } from '../packages/telemetry/src/trace/span';
import { DEFAULT_SPAN_LIMITS } from '../packages/telemetry/src/telemetry.constants';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

const summaries = (spans: SpanData[]) =>
  spans.filter((s) => s.attributes['bunavel.collapsed.count'] !== undefined);
const counts = (spans: SpanData[]) =>
  summaries(spans).map((s) => s.attributes['bunavel.collapsed.count']);

/** Waits until `ready()` holds (polling), so a slow runner can't flake timing tests. */
async function until(ready: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = performance.now() + timeoutMs;

  while (!ready() && performance.now() < end) await Bun.sleep(5);
}

describe('CollapseSpanProcessor', () => {
  const PARENT = 'f'.repeat(16);
  let n = 0;

  function setup(keep: number, timing: Partial<CollapseTiming> = {}) {
    const out: SpanData[] = [];
    const p = new CollapseSpanProcessor(
      { keep, keyAttributes: ['k'], keyNames: ['k'], maxHeld: 8192, maxRuns: 50_000 },
      (s) => out.push(s),
      {
        graceMs: 5,
        ...timing,
      },
    );

    opened.push({ close: async () => p.shutdown() });

    const end = (k = 'a', parent: string | null = PARENT): Span => {
      const context = {
        traceId: 'a'.repeat(32),
        spanId: (++n).toString(16).padStart(16, '0'),
        traceFlags: 1,
      };
      const span = new Span(
        'tick',
        1,
        context,
        parent ?? undefined,
        Bun.nanoseconds(),
        true,
        DEFAULT_SPAN_LIMITS,
        (s) => p.onEnd(s),
      );

      span.setAttribute('k', k);
      span.end();

      return span;
    };

    return { out, p, end };
  }

  test('a run whose parent never ends is summarised once idle', async () => {
    const { out, end } = setup(1, { idleMs: 20 });

    for (let i = 0; i < 4; i++) end();

    expect(out).toHaveLength(1);
    await until(() => out.length === 2);
    expect(out).toHaveLength(2);
    expect(out[1]!.attributes['bunavel.collapsed.count']).toBe(3);
    expect(out[1]!.parentSpanId).toBe(PARENT);
  });

  test('each run idles on its own: a busy sibling run does not hold it', async () => {
    const { out, end } = setup(1, { idleMs: 40 });

    for (let i = 0; i < 4; i++) end('a');

    for (let i = 0; i < 12; i++) {
      end('b');
      await Bun.sleep(10);
    }

    const isA = (s: SpanData) => s.attributes.k === 'a';

    await until(() => summaries(out).some(isA));
    const a = summaries(out).find(isA);

    expect(a?.attributes['bunavel.collapsed.count']).toBe(3);
  });

  test('a long run sends summaries as it goes: by age and by folded count', async () => {
    const aged = setup(1, { maxAgeMs: 30, idleMs: 60_000 });

    for (let i = 0; i < 4; i++) aged.end();

    await until(() => counts(aged.out).length === 1);
    expect(counts(aged.out)).toEqual([3]);

    for (let i = 0; i < 3; i++) aged.end();

    await until(() => counts(aged.out).length === 2);
    // Still folding after the summary: the kept span isn't kept again.
    expect(counts(aged.out)).toEqual([3, 3]);

    const big = setup(1, { maxFolded: 3, idleMs: 60_000 });

    for (let i = 0; i < 10; i++) big.end();

    await until(() => counts(big.out).length === 3);
    expect(counts(big.out)).toEqual([3, 3, 3]);
  });

  /** The run stats of each summary: count, run count, and finite durations. */
  const stats = (out: SpanData[]) =>
    summaries(out).map((s) => {
      const a = s.attributes;
      const min = a['bunavel.collapsed.run.duration.min_ns'] as number;
      const max = a['bunavel.collapsed.run.duration.max_ns'] as number;
      const total = a['bunavel.collapsed.run.duration.total_ns'] as number;

      expect(Number.isFinite(min) && min >= 0 && min <= max && max <= total).toBe(true);

      return [a['bunavel.collapsed.count'], a['bunavel.collapsed.run.count']];
    });

  test('summaries sent by folded count keep their run stats (spans still held)', () => {
    const { out, p, end } = setup(5, { maxFolded: 10, idleMs: 60_000, graceMs: 60_000 });

    for (let i = 0; i < 30; i++) end();

    p.flush();

    // 5 kept and 10 folded, then 10, then 5: every held span counted when it settles.
    expect(stats(out)).toEqual([
      [10, 15],
      [10, 10],
      [5, 5],
    ]);
  });

  test('summaries sent by age keep their run stats', async () => {
    const { out, end } = setup(1, { maxAgeMs: 30, idleMs: 60_000 });

    for (let i = 0; i < 4; i++) end();

    await until(() => summaries(out).length === 1);

    for (let i = 0; i < 3; i++) end();

    await until(() => summaries(out).length === 2);
    expect(stats(out)).toEqual([
      [3, 4],
      [3, 3],
    ]);
  });

  test('held spans are capped per run and in all: the oldest folds at once', () => {
    const one = setup(0, { maxPendingPerRun: 10, maxPending: 15, graceMs: 60_000 });

    for (let i = 0; i < 100; i++) one.end();

    expect(one.p.collapsed).toBe(90);
    one.p.flush();
    expect(stats(one.out)).toEqual([[100, 100]]);

    const two = setup(0, { maxPendingPerRun: 10, maxPending: 15, graceMs: 60_000 });

    for (let i = 0; i < 10; i++) two.end('a');

    for (let i = 0; i < 10; i++) two.end('b');

    expect(two.p.collapsed).toBe(5);
  });

  test('past maxRuns, new runs are not collapsed, and counted', () => {
    const { out, p, end } = setup(0, { maxRuns: 2, graceMs: 60_000 });

    for (const k of ['a', 'b', 'c', 'c']) end(k);

    expect(p.runsFull).toBe(2);
    expect(out.map((s) => s.attributes.k)).toEqual(['c', 'c']);
  });

  test('a flush keeps the run open: its kept spans are not kept again', () => {
    const { out, p, end } = setup(2, { graceMs: 60_000, idleMs: 60_000 });

    for (let i = 0; i < 3; i++) end();

    p.flush();
    // Two kept, and the one folded span exported itself.
    expect(out).toHaveLength(3);

    for (let i = 0; i < 3; i++) end();

    p.flush();
    expect(counts(out)).toEqual([3]);
  });

  test('a key attribute only on Object.prototype is no key attribute', () => {
    const out: SpanData[] = [];
    const p = new CollapseSpanProcessor(
      {
        keep: 0,
        keyAttributes: ['toString'],
        keyNames: ['toString'],
        maxHeld: 8192,
        maxRuns: 50_000,
      },
      (s) => out.push(s),
    );

    opened.push({ close: async () => p.shutdown() });

    for (let i = 0; i < 3; i++)
      new Span(
        'tick',
        1,
        { traceId: 'a'.repeat(32), spanId: (++n).toString(16).padStart(16, '0'), traceFlags: 1 },
        PARENT,
        Bun.nanoseconds(),
        true,
        DEFAULT_SPAN_LIMITS,
        (s) => p.onEnd(s),
      ).end();

    expect(out).toHaveLength(3);
  });

  test('held candidates are let go as they settle, under steady load', async () => {
    const { p, end } = setup(0, { graceMs: 5 });
    const held = (p as unknown as { held: Set<unknown> }).held;
    let most = 0;

    for (let round = 0; round < 20; round++) {
      for (let i = 0; i < 10; i++) end();

      most = Math.max(most, held.size);
      await Bun.sleep(8);
    }

    // Settled entries leave the set: it empties, whatever was held at the peak.
    await until(() => held.size === 0);
    expect(most).toBeGreaterThan(0);
    expect(held.size).toBe(0);
  });

  test('past the global hold cap, the oldest candidate of all settles, and is counted', () => {
    const { out, p, end } = setup(0, { graceMs: 60_000, maxPending: 3, maxPendingPerRun: 100 });
    const first = end('a');

    end('a');
    end('b');
    end('b');

    expect(p.graceCut).toBe(1);
    expect(p.collapsed).toBe(1);
    expect(out).toHaveLength(0);
    p.flush();
    // The first 'a' was folded early: run a still folds two, run b two.
    expect(summaries(out).map((s) => s.attributes.k)).toEqual(['a', 'b']);
    expect(summaries(out)[0]!.spanId).toBe(first.spanId);
  });

  test('the summary takes the first folded span id (its log lines link to it)', () => {
    const { out, p, end } = setup(0, { graceMs: 60_000 });
    const first = end();

    end();
    end();
    p.flush();

    expect(summaries(out)[0]!.spanId).toBe(first.spanId);
  });

  test('a span exported in place of a summary of one keeps its run counted', () => {
    const { out, p, end } = setup(2, { graceMs: 60_000, idleMs: 60_000 });

    for (let i = 0; i < 3; i++) end();

    p.flush();

    for (let i = 0; i < 4; i++) end();

    p.flush();
    expect(stats(out)).toEqual([[4, 7]]);
  });

  test('a new run under a parent whose earlier run closed still closes after the hold', async () => {
    const { out, p, end } = setup(0, { graceMs: 10, idleMs: 60_000 });
    const parentId = 'c'.repeat(16);

    for (let i = 0; i < 8; i++) end('a', parentId);

    // The parent ends while its run is open: the run closes after the hold.
    new Span(
      'parent',
      1,
      { traceId: 'a'.repeat(32), spanId: parentId, traceFlags: 1 },
      undefined,
      Bun.nanoseconds(),
      true,
      DEFAULT_SPAN_LIMITS,
      (s) => p.onEnd(s),
    ).end();
    await until(() => counts(out).length === 1);
    expect(counts(out)).toEqual([8]);

    // Later children of the same (ended) parent: a new run, closed after the hold too.
    for (let i = 0; i < 8; i++) end('a', parentId);

    await until(() => counts(out).length === 2);
    expect(counts(out)).toEqual([8, 8]);
  });

  test('a run of children ending after their parent closes after the hold, not when idle', async () => {
    const { out, p, end } = setup(0, { graceMs: 10, idleMs: 60_000 });
    const parent = new Span(
      'parent',
      1,
      { traceId: 'a'.repeat(32), spanId: 'd'.repeat(16), traceFlags: 1 },
      undefined,
      Bun.nanoseconds(),
      true,
      DEFAULT_SPAN_LIMITS,
      (s) => p.onEnd(s),
    );

    // Its children started under it (the tracer notes that), then it ended first.
    markParent(parent.context);
    parent.end();

    for (let i = 0; i < 3; i++) end('a', parent.spanId);

    await until(() => counts(out).length === 1);
    expect(counts(out)).toEqual([3]);
  });

  test('summaries wait in the outbox while the next processor has no room', async () => {
    const out: SpanData[] = [];
    let space = 0;
    const p = new CollapseSpanProcessor(
      { keep: 0, keyAttributes: ['k'], keyNames: ['k'], maxHeld: 8192, maxRuns: 50_000 },
      (s) => out.push(s),
      { graceMs: 10, idleMs: 60_000 },
      () => space,
    );

    opened.push({ close: async () => p.shutdown() });

    for (const k of ['a', 'b', 'c'])
      for (let i = 0; i < 2; i++) {
        const span = new Span(
          'tick',
          1,
          { traceId: 'a'.repeat(32), spanId: (++n).toString(16).padStart(16, '0'), traceFlags: 1 },
          PARENT,
          Bun.nanoseconds(),
          true,
          DEFAULT_SPAN_LIMITS,
          (s) => p.onEnd(s),
        );

        span.setAttribute('k', k);
        span.end();
      }

    p.flush();
    expect(out).toHaveLength(0);
    expect(p.outbox.waiting).toBe(3);
    space = 2;
    expect(p.outbox.drain()).toBe(false);
    expect(out).toHaveLength(2);
    space = 100;
    await until(() => out.length === 3);
    expect(out).toHaveLength(3);
    expect(p.outbox.waiting).toBe(0);
  });

  test('after a summary sent by folded count, the rest of the run still ages out', async () => {
    const { out, end } = setup(1, { maxFolded: 3, maxAgeMs: 30, idleMs: 60_000 });

    for (let i = 0; i < 6; i++) end();

    // 3 folded (a summary by count), then 2 more: summarised by age, not left for 60 s.
    await until(() => counts(out).length === 2);
    expect(counts(out)).toEqual([3, 2]);
  });

  test('a failed span opens no run, and counts in a run already open', () => {
    const { out, p } = setup(0, { graceMs: 60_000, idleMs: 60_000 });

    const make = (fail: boolean) => {
      const span = new Span(
        'tick',
        1,
        { traceId: 'a'.repeat(32), spanId: (++n).toString(16).padStart(16, '0'), traceFlags: 1 },
        PARENT,
        Bun.nanoseconds(),
        true,
        DEFAULT_SPAN_LIMITS,
        (s) => p.onEnd(s),
      );

      span.setAttribute('k', 'a');

      if (fail) span.setStatus(SpanStatusCode.ERROR, 'boom');

      span.end();
    };

    const runs = (p as unknown as { runs: Map<string, unknown> }).runs;

    // Alone, a failed span could never fold: it opens no run (the table stays free).
    make(true);
    expect(runs.size).toBe(0);
    out.length = 0;

    make(false);
    make(true);
    make(false);
    make(false);
    p.flush();

    expect(stats(out)).toEqual([[3, 4]]);
    expect(summaries(out)[0]!.attributes['bunavel.collapsed.run.errors']).toBe(1);
  });

  test('a run that only kept spans closes as its parent ends', () => {
    const { p, end } = setup(5, { graceMs: 60_000, idleMs: 60_000 });
    const runs = (p as unknown as { runs: Map<string, unknown> }).runs;
    const parentId = 'e'.repeat(16);

    for (const k of ['a', 'b', 'c']) end(k, parentId);

    expect(runs.size).toBe(1);
    new Span(
      'parent',
      1,
      { traceId: 'a'.repeat(32), spanId: parentId, traceFlags: 1 },
      undefined,
      Bun.nanoseconds(),
      true,
      DEFAULT_SPAN_LIMITS,
      (s) => p.onEnd(s),
    ).end();
    expect(runs.size).toBe(0);
  });

  test('under load, runs close as requests end and folding goes on (fake clock)', () => {
    let clock = 0;
    const out: SpanData[] = [];
    const p = new CollapseSpanProcessor(
      {
        keep: 5,
        keyAttributes: ['k'],
        keyNames: ['k'],
        maxHeld: 8192,
        maxRuns: 50_000,
      },
      (s) => void out.push(s),
      { graceMs: 500, idleMs: 30_000, maxPending: 8192, maxRuns: 50_000, now: () => clock },
    );

    opened.push({ close: async () => p.shutdown() });
    const sweep = () => (p as unknown as { sweep(): void }).sweep();
    const ctx = (spanId: string) => ({ traceId: 'a'.repeat(32), spanId, traceFlags: 1 });

    const make = (spanId: string, parent: string | undefined, k?: string) => {
      const span = new Span('op', 3, ctx(spanId), parent, clock, true, DEFAULT_SPAN_LIMITS, (s) =>
        p.onEnd(s),
      );

      if (k !== undefined) span.setAttribute('k', k);

      span.end(clock);
    };

    let id = 0;
    // Ids of their own: other tests' propagated ids stay noted process-wide.
    const next = () => `f${(++id).toString(16).padStart(15, '0')}`;
    // 1500 requests a second for 1.5 s: each with 8 distinct keyed children and a 20-query loop.
    const step = 1e9 / 1500;
    let lastSweep = 0;

    for (let r = 0; r < 2250; r++) {
      clock += step;
      const parent = next();

      for (let c = 0; c < 8; c++) make(next(), parent, `child-${c}`);

      for (let q = 0; q < 20; q++) make(next(), parent, 'loop');

      make(parent, undefined);

      if (clock - lastSweep >= 500e6) {
        sweep();
        lastSweep = clock;
      }
    }

    clock += 2e9;
    sweep();

    expect(p.runsFull).toBe(0);
    // Every loop folds 15 of its 20 queries.
    expect(p.collapsed).toBe(2250 * 15);
    expect(counts(out).length).toBe(2250);
    p.flush();
  });

  test('long key values are cut and hashed: runs still tell them apart', () => {
    const { out, p, end } = setup(0, { graceMs: 60_000 });
    const long = 'x'.repeat(1000);

    for (let i = 0; i < 2; i++) end(`${long}a`);

    for (let i = 0; i < 2; i++) end(`${long}b`);

    p.flush();
    expect(counts(out)).toEqual([2, 2]);
  });

  test('a held candidate that gets a child within the grace goes on whole', async () => {
    const { out, p, end } = setup(0, { graceMs: 30 });
    const spans = [end(), end(), end()];

    markParent(spans[1]!.context);
    await until(() => p.collapsed === 2);

    // Settled after the grace: the one with a child went on, the others are folded.
    expect(out.map((s) => s.spanId)).toEqual([spans[1]!.spanId]);
    expect(p.collapsed).toBe(2);
    p.flush();
    expect(counts(out)).toEqual([2]);
  });

  test('spans whose parent is remote, roots and spans with links are not folded', () => {
    const { out, p, end } = setup(0);

    for (let i = 0; i < 3; i++) {
      end('a', null);
      const linkedSpan = new Span(
        'tick',
        1,
        { traceId: 'a'.repeat(32), spanId: (++n).toString(16).padStart(16, '0'), traceFlags: 1 },
        PARENT,
        Bun.nanoseconds(),
        true,
        DEFAULT_SPAN_LIMITS,
        (s) => p.onEnd(s),
      );

      linkedSpan.setAttribute('k', 'b');
      linkedSpan.addLink({ traceId: 'b'.repeat(32), spanId: '1'.repeat(16) });
      linkedSpan.end();
    }

    const remote = new Span(
      'tick',
      1,
      { traceId: 'a'.repeat(32), spanId: 'e'.repeat(16), traceFlags: 1 },
      PARENT,
      Bun.nanoseconds(),
      true,
      DEFAULT_SPAN_LIMITS,
      (s) => p.onEnd(s),
    );

    remote.parentRemote = true;
    remote.setAttribute('k', 'c');
    remote.end();

    p.flush();
    expect(out).toHaveLength(7);
    expect(p.collapsed).toBe(0);
  });

  test('an id linked to while untracked stays noted through a burst younger than the hold', () => {
    // A long grace: the burst below is all younger than the hold window, so none of it may
    // push the first id out, however far past the soft cap it goes.
    const { out, p } = setup(0, { graceMs: 60_000 });

    const make = (): Span => {
      const span = new Span(
        'tick',
        1,
        { traceId: 'a'.repeat(32), spanId: (++n).toString(16).padStart(16, '0'), traceFlags: 1 },
        PARENT,
        Bun.nanoseconds(),
        true,
        DEFAULT_SPAN_LIMITS,
        (s) => p.onEnd(s),
      );

      span.setAttribute('k', 'a');

      return span;
    };

    // Made by hand, not by a tracer: no tracked context to flag, only the id to note.
    const target = make();
    const sibling = make();

    markLinked(target.spanId);

    for (let i = 0; i < 20_000; i++) markLinked((0x2000000 + i).toString(16).padStart(16, '0'));

    target.end();
    sibling.end();
    p.flush();

    // The target goes on whole; its sibling, alone, is sent as itself, not as a summary.
    expect(out.map((s) => s.spanId).sort()).toEqual([target.spanId, sibling.spanId].sort());
    expect(summaries(out)).toHaveLength(0);
  });

  test('a held candidate known only by a linked id goes on whole at shutdown', () => {
    // The last stage to close clears the by-id references: it must settle what it holds first.
    const { out, p } = setup(1, { graceMs: 5_000 });
    const ids: string[] = [];

    for (let i = 0; i < 4; i++) {
      // Frozen: no flag can be set on the context, so only the noted id protects it.
      const context = Object.freeze({
        traceId: 'a'.repeat(32),
        spanId: (++n).toString(16).padStart(16, '0'),
        traceFlags: 1,
      });
      const span = new Span(
        'tick',
        1,
        context,
        PARENT,
        Bun.nanoseconds(),
        true,
        DEFAULT_SPAN_LIMITS,
        (s) => p.onEnd(s),
      );

      span.setAttribute('k', 'a');
      span.end();
      ids.push(context.spanId);
    }

    markLinked(ids[2]!);
    p.shutdown();

    expect(
      out.some((s) => s.spanId === ids[2] && s.attributes['bunavel.collapsed.count'] === undefined),
    ).toBe(true);
  });
});
