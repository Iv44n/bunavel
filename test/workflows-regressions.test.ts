import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import {
  ManualWorkflowClock,
  SqlWorkflowStore,
  Workflow,
  type WorkflowContext,
  type WorkflowRunner,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

afterEach(closeWorkflowApps);
/** Reads a counter a step function bumps (a loop condition the linter can't see change). */
const count = (read: () => number) => read();
const dbFile = join(tmpdir(), `bunavel-wf-reg-${process.pid}-${Date.now()}.sqlite`);

afterAll(() => rmSync(dbFile, { force: true }));

describe('workflows regressions: replay', () => {
  test('Promise.all over branches of several steps replays, whatever order they settled in', async () => {
    const calls: string[] = [];

    @Workflow('branches')
    class Branches implements WorkflowRunner<void, string[]> {
      async run(ctx: WorkflowContext) {
        const branch = async (n: string, ms: number) => {
          await ctx.step(`${n}1`, async () => {
            await Bun.sleep(ms);
            calls.push(`${n}1`);

            return n;
          });

          return ctx.step(`${n}2`, () => (calls.push(`${n}2`), `${n}2`));
        };

        // Live, b1 settles first, so b2 starts before a2; a replay resolves a1 first.
        const r = await Promise.all([branch('a', 30), branch('b', 1)]);

        await ctx.sleep('nap', '1m');

        return r;
      }
    }
    const { client, worker } = await bootWorkflows([Branches]);
    const { id } = await client.start(Branches, undefined);

    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toEqual(['a2', 'b2']);
    expect(calls.sort()).toEqual(['a1', 'a2', 'b1', 'b2']);
  });

  test('Promise.all over executeChild replays (two operations per child)', async () => {
    @Workflow('slow-kid')
    class SlowKid implements WorkflowRunner<number, number> {
      async run(ctx: WorkflowContext, n: number) {
        await ctx.sleep('think', `${n}m`);

        return n * 10;
      }
    }
    @Workflow('fan-out')
    class FanOut implements WorkflowRunner<void, number[]> {
      async run(ctx: WorkflowContext) {
        const out = await Promise.all([3, 1, 2].map((n) => ctx.executeChild(SlowKid, n)));

        await ctx.sleep('after', '1m');

        return out;
      }
    }
    const { client, worker } = await bootWorkflows([SlowKid, FanOut]);
    const { id } = await client.start(FanOut, undefined);

    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toEqual([30, 10, 20]);
  });
});

describe('workflows regressions: leases and fencing', () => {
  test('a worker never re-claims an instance it is still running, even after its lease lapsed', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));

    @Workflow('gated')
    class Gated implements WorkflowRunner<void, number> {
      async run(ctx: WorkflowContext) {
        return ctx.step('s', async () => {
          calls++;
          await gate;

          return calls;
        });
      }
    }
    const t = await bootWorkflows([Gated], { worker: { autoStart: false } });
    const { id } = await t.client.start(Gated, undefined);
    const first = t.worker.drain();

    while (count(() => calls) === 0) await Bun.sleep(2);

    t.clock.advance('31s'); // past the lease, no renewal
    const second = t.worker.drain();

    await Bun.sleep(30);
    expect(calls).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(await t.client.result(id)).toBe(1);
  });

  test("a stale execution's writes are fenced: its step result isn't journaled", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let runs = 0;

    @Workflow('stale')
    class Stale implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        return ctx.step('s', async () => {
          if (++runs === 1) {
            await gate;

            return 'stale';
          }

          return 'fresh';
        });
      }
    }
    const t = await bootWorkflows([Stale], { worker: { autoStart: false } });
    const store = t.app.get(SqlWorkflowStore);
    const { id } = await t.client.start(Stale, undefined);
    const draining = t.worker.drain();

    while (count(() => runs) === 0) await Bun.sleep(2);

    t.clock.advance('31s');
    // Another worker takes the instance over (a fresh lease token).
    const [stolen] = await store.claim({
      now: t.clock.now(),
      leaseMs: 30_000,
      max: 1,
      workflows: [{ name: 'stale', versions: [1] }],
    });

    expect(stolen!.id).toBe(id);
    release();
    await draining;
    expect(await store.journal.load(id)).toEqual([]);
    expect(t.events.some((e) => e.type === 'lease-lost')).toBe(true);
    // The first finished write wins, and writers read back what the journal holds.
    const entry = (result: string) => ({
      seq: 0,
      kind: 'step' as const,
      name: 's',
      state: 'done' as const,
      result,
      error: undefined,
      attempts: 1,
      wakeAt: undefined,
      progress: undefined,
      startedAt: 1,
      finishedAt: 1,
    });

    expect((await store.journal.write(id, stolen!.lockedBy!, [entry('first')]))![0]!.result).toBe(
      'first',
    );
    expect((await store.journal.write(id, stolen!.lockedBy!, [entry('second')]))![0]!.result).toBe(
      'first',
    );
    expect(await store.journal.write(id, 'not-the-lease', [entry('x')])).toBeUndefined();
  });
});

describe('workflows regressions: invalid options fail the instance', () => {
  test('bad step and child options, a throwing backoff and a bad timer fail instead of looping', async () => {
    @Workflow('kid')
    class Kid implements WorkflowRunner<void, void> {
      async run() {}
    }
    const cases: Record<string, (ctx: WorkflowContext) => Promise<unknown>> = {
      timeout: (ctx) => ctx.step('x', () => 1, { timeout: 'soon' as never }),
      priority: (ctx) => ctx.executeChild(Kid, undefined, { priority: 0 }),
      longId: (ctx) => ctx.executeChild(Kid, undefined, { id: 'x'.repeat(200) }),
      backoff: (ctx) =>
        ctx.step(
          'y',
          () => {
            throw new Error('boom');
          },
          {
            retry: {
              attempts: 3,
              backoff: () => {
                throw new Error('bad backoff');
              },
            },
          },
        ),
      timer: (ctx) => ctx.waitForAny('w', { t: ctx.timer('later' as never) }),
    };

    @Workflow('bad-options')
    class BadOptions implements WorkflowRunner<string, void> {
      async run(ctx: WorkflowContext, which: string) {
        await cases[which]!(ctx);
      }
    }
    const { client, worker } = await bootWorkflows([Kid, BadOptions]);
    const ids: Record<string, string> = {};

    for (const which of Object.keys(cases)) ids[which] = (await client.start(BadOptions, which)).id;

    await worker.drain({ advanceTimers: true, maxRounds: 50 });

    for (const [which, id] of Object.entries(ids)) {
      const s = await client.getStatus(id);

      expect([which, s.status, s.executions]).toEqual([which, 'failed', 1]);
    }

    expect((await client.getStatus(ids.backoff!)).error?.name).toBe('WorkflowDefinitionError');
  });

  test('a heartbeat after the attempt settled changes nothing', async () => {
    let calls = 0;

    @Workflow('late-heartbeat')
    class LateHeartbeat implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        let r: string;

        try {
          r = await ctx.step(
            'slow',
            async (step) => {
              if (++calls > 1) return 'ok';

              await Bun.sleep(60);
              await step.heartbeat({ p: 1 });

              return 'late';
            },
            { timeout: 15, retry: false },
          );
        } catch {
          r = await ctx.step('fallback', () => 'fb');
        }

        await ctx.sleep('nap', '1h');

        return r;
      }
    }
    const { client, worker } = await bootWorkflows([LateHeartbeat]);
    const { id } = await client.start(LateHeartbeat, undefined);

    await worker.drain();
    await Bun.sleep(100); // the timed-out attempt heartbeats now
    const slow = (await client.getStatus(id, { journal: true })).journal!.find(
      (e) => e.name === 'slow',
    );

    expect(slow?.state).toBe('failed');
    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toBe('fb');
    expect(calls).toBe(1);
  });
});

describe('workflows regressions: signals', () => {
  test('a keyed wait with match does not spin on a pending signal it passed over', async () => {
    @Workflow('keyed-match')
    class KeyedMatch implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        return ctx.waitForSignal<{ ok: boolean }>('approve', {
          key: 'order-1',
          match: (p) => p.ok,
        });
      }
    }
    const t = await bootWorkflows([KeyedMatch]);
    const { id } = await t.client.start(KeyedMatch, undefined);

    await t.worker.drain();
    await t.client.signal({ key: 'order-1' }, 'approve', { ok: false });
    const r = await t.worker.drain({ maxRounds: 50 });

    expect(r.executions).toBeLessThanOrEqual(1);
    expect((await t.client.getStatus(id)).availableAt).toBeUndefined();
    await t.client.signal({ key: 'order-1' }, 'approve', { ok: true });
    await t.worker.drain();
    expect(await t.client.result(id)).toEqual({ ok: true });
  });

  test('waitForAny keeps its keyed wait after losing a race for the signal', async () => {
    @Workflow('any-keyed')
    class AnyKeyed implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        return ctx.waitForAny('w', { sig: ctx.signalWait('go', { key: 'k' }) });
      }
    }
    const t = await bootWorkflows([AnyKeyed], { worker: { autoStart: false, concurrency: 10 } });
    const a = await t.client.start(AnyKeyed, undefined);
    const b = await t.client.start(AnyKeyed, undefined);

    await t.worker.drain();
    await t.client.signal({ key: 'k' }, 'go', 1);
    await t.worker.drain();
    await t.client.signal({ key: 'k' }, 'go', 2);
    await t.worker.drain();
    expect([
      (await t.client.getStatus(a.id)).status,
      (await t.client.getStatus(b.id)).status,
    ]).toEqual(['completed', 'completed']);
  });

  test('match finds a signal behind more than a page of unmatched ones', async () => {
    @Workflow('needle')
    class Needle implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        return ctx.waitForSignal<{ n: number }>('evt', { match: (p) => p.n === 999 });
      }
    }
    const { client, worker } = await bootWorkflows([Needle]);
    const { id } = await client.start(Needle, undefined);

    await worker.drain();

    for (let n = 0; n < 150; n++) await client.signal(id, 'evt', { n });

    await client.signal(id, 'evt', { n: 999 });
    await worker.drain();
    expect(await client.result(id)).toEqual({ n: 999 });
  });
});

describe('workflows regressions: limits, retry, schedules, purge', () => {
  test('a concurrency-limited backlog does not starve other workflows', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let otherRan = 0;

    @Workflow('q', { concurrency: { limit: 1 } })
    class Q implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('s', () => gate);
      }
    }
    @Workflow('other')
    class Other implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('s', () => void otherRan++);
      }
    }
    const t = await bootWorkflows([Q, Other], {
      worker: { autoStart: false, concurrency: 10, pollInterval: 10 },
    });

    for (let i = 0; i < 60; i++) await t.client.start(Q, undefined);

    await t.client.start(Other, undefined);
    await t.worker.start();
    await Bun.sleep(150);
    expect(otherRan).toBe(1);
    release();
    const done = async () =>
      (await t.client.list({ workflow: 'q', status: 'completed', limit: 100 })).items.length;

    while ((await done()) < 60) await Bun.sleep(10);

    expect(
      (await t.client.list({ workflow: 'q', status: 'completed', limit: 100 })).items,
    ).toHaveLength(60);
  });

  test('retry() of a parent restarts its failed child; a completed child is reused', async () => {
    let failKid = true;
    let kidRuns = 0;
    let goodRuns = 0;

    @Workflow('flaky-kid')
    class FlakyKid implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        return ctx.step(
          'w',
          () => {
            kidRuns++;

            if (failKid) throw new Error('down');

            return 'ok';
          },
          { retry: false },
        );
      }
    }
    @Workflow('good-kid')
    class GoodKid implements WorkflowRunner<void, string> {
      async run() {
        goodRuns++;

        return 'good';
      }
    }
    @Workflow('parent-of-two')
    class Parent implements WorkflowRunner<void, string[]> {
      async run(ctx: WorkflowContext) {
        const good = await ctx.executeChild(GoodKid, undefined);

        return [good, await ctx.executeChild(FlakyKid, undefined)];
      }
    }
    const { client, worker } = await bootWorkflows([FlakyKid, GoodKid, Parent]);
    const { id } = await client.start(Parent, undefined);

    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('failed');
    failKid = false;
    await client.retry(id);
    await worker.drain();
    expect(await client.result(id)).toEqual(['good', 'ok']);
    expect([kidRuns, goodRuns]).toEqual([2, 1]);
  });

  test('resume after a pause skips the paused period, even with missed: all', async () => {
    @Workflow('tick')
    class Tick implements WorkflowRunner<void, void> {
      async run() {}
    }
    const { client, worker, clock } = await bootWorkflows([Tick]);

    await client.schedules.upsert({
      id: 's',
      workflow: Tick,
      every: '1h',
      missed: 'all',
      overlap: 'allow',
    });
    clock.advance('1h');
    await worker.drain();
    await client.schedules.pause('s');
    clock.advance('6h');
    await worker.drain();
    await client.schedules.resume('s');
    clock.advance('1h');
    await worker.drain();
    expect((await client.schedules.get('s'))!.fired).toBe(2);
  });

  test("a worker never removes another service's declared schedules; progress survives a spec change", async () => {
    @Workflow('billing', { schedules: [{ id: 'nightly', every: '1h', missed: 'once', limit: 5 }] })
    class Billing implements WorkflowRunner<void, void> {
      async run() {}
    }
    @Workflow('reports')
    class Reports implements WorkflowRunner<void, void> {
      async run() {}
    }
    const clock = new ManualWorkflowClock();
    const store = () => ({ sql: new SQL(`sqlite://${dbFile}`), tablePrefix: 'reg_' });
    const a = await bootWorkflows([Billing], { clock, store: store() });

    clock.advance('1h');
    await a.worker.drain();
    await a.app.close();
    const b = await bootWorkflows([Reports], { clock, store: store() });

    clock.advance('6m');
    await b.worker.drain();
    expect((await b.client.schedules.get('nightly'))?.fired).toBe(1);
    await b.app.close();
    const c = await bootWorkflows([Reports], { clock, store: store() });
    const info = await c.client.schedules.upsert({
      id: 'nightly',
      workflow: 'billing',
      every: '2h',
    });

    // The count survives; the last occurrence counts as the change (nothing old is backfilled).
    expect([info.fired, info.lastAt?.toISOString()]).toEqual([1, '2026-01-01T01:06:00.000Z']);
  });

  test('purge keeps a finished child while its parent is unfinished', async () => {
    @Workflow('quick-kid')
    class QuickKid implements WorkflowRunner<void, string> {
      async run() {
        return 'kid';
      }
    }
    @Workflow('waiting-parent')
    class WaitingParent implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        const child = await ctx.startChild(QuickKid, undefined);

        await ctx.sleep('long', '7d');

        return child.result();
      }
    }
    const { client, worker, clock } = await bootWorkflows([QuickKid, WaitingParent]);
    const { id } = await client.start(WaitingParent, undefined);

    await worker.drain();
    clock.advance('3d');
    expect((await client.purge({ olderThan: '1d' })).instances).toBe(0);
    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toBe('kid');
  });

  test('compensation journal names fit even for the longest step names', async () => {
    const name = 's'.repeat(512);
    let undone = false;

    @Workflow('long-names')
    class LongNames implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step(name, () => 1, { compensate: () => void (undone = true) });
        ctx.fail('undo it');
      }
    }
    const { client, worker } = await bootWorkflows([LongNames]);
    const { id } = await client.start(LongNames, undefined);

    await worker.drain();
    expect([(await client.getStatus(id)).status, undone]).toEqual(['failed', true]);
  });
});
