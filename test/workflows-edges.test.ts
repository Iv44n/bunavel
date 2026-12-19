import { afterEach, describe, expect, test } from 'bun:test';
import {
  SqlWorkflowStore,
  Workflow,
  WorkflowError,
  type WorkflowContext,
  type WorkflowRunner,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

afterEach(closeWorkflowApps);

describe('workflows: retry with unwinding children', () => {
  test('retry() refuses while a child has a pending cancel, then works once it ends', async () => {
    let fail = true;
    let kidRuns = 0;

    @Workflow('nap-kid')
    class NapKid implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        await ctx.step('work', () => ++kidRuns);
        await ctx.sleep('nap', '1h');

        return 'ok';
      }
    }
    @Workflow('fails-after-signal')
    class FailsAfterSignal implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        const h = await ctx.startChild(NapKid, undefined);

        await ctx.waitForSignal('go');
        await ctx.step(
          'boom',
          () => {
            if (fail) throw new Error('x');
          },
          { retry: false },
        );

        return h.result();
      }
    }
    const { client, worker } = await bootWorkflows([NapKid, FailsAfterSignal]);
    const { id } = await client.start(FailsAfterSignal, undefined);

    await worker.drain();
    await client.signal(id, 'go', 1);
    await worker.drain({ maxRounds: 1 }); // the parent fails; its child is flagged for cancel
    expect((await client.getStatus(id)).status).toBe('failed');
    fail = false;
    await expect(client.retry(id)).rejects.toThrow('running or unwinding');
    await worker.drain(); // the child compensates and ends cancelled
    await client.retry(id);
    await client.signal(id, 'go', 1);
    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toBe('ok');
    expect(kidRuns).toBe(2);
  });

  test('a grandchild with a pending cancel also refuses the retry', async () => {
    @Workflow('grandkid')
    class GrandKid implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.sleep('nap', '1h');
      }
    }
    @Workflow('middle')
    class Middle implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        await ctx.startChild(GrandKid, undefined, { id: 'g', parentClose: 'abandon' });

        return 'done';
      }
    }
    @Workflow('top')
    class Top implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.executeChild(Middle, undefined);
        ctx.fail('top fails');
      }
    }
    const { client, worker, app } = await bootWorkflows([GrandKid, Middle, Top]);
    const { id } = await client.start(Top, undefined);

    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('failed');
    // Flag the abandoned grandchild for cancel without letting a worker run it yet.
    await app.get(SqlWorkflowStore).update('g', { cancel_requested: 'cancel' });
    const err = await client.retry(id).catch((e) => e);

    expect(err).toBeInstanceOf(WorkflowError);
    expect((err as Error).message).toContain('"g"');
  });
});

describe('workflows: abandoned branches and commits', () => {
  test('a branch behind a plain await runs nothing after the execution ended, and is reported', async () => {
    let ran = 0;
    const warnings: string[] = [];

    @Workflow('plain-await')
    class PlainAwait implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        return Promise.all([
          ctx.waitForSignal('go'),
          (async () => {
            await Bun.sleep(30); // not ctx: the run goes quiet without it

            return ctx.step('late', () => ++ran);
          })(),
        ]);
      }
    }
    const { client, worker, events } = await bootWorkflows([PlainAwait], {
      logger: { debug() {}, warn: (m) => void warnings.push(m), error() {} },
    });
    const { id } = await client.start(PlainAwait, undefined);

    await worker.drain();
    await Bun.sleep(80);
    expect(ran).toBe(0);
    expect(events.some((e) => e.type === 'lease-lost')).toBe(false);
    expect(warnings.some((w) => w.includes('step "late"') && w.includes('outside ctx'))).toBe(true);
    expect((await client.getStatus(id)).status).toBe('suspended');
  });

  test('a duplicate name lets sibling branches replay so their steps are undone', async () => {
    const undone: string[] = [];

    @Workflow('dupe-branches')
    class DupeBranches implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        const a = (async () => {
          await ctx.step('a1', () => 1, { compensate: () => void undone.push('a1') });
          await ctx.step('a2', () => 2, { compensate: () => void undone.push('a2') });
        })();
        const b = (async () => {
          await ctx.sleep('wait', '1m');
          await ctx.step('a1', () => 3); // the same name again: a definition error
        })();

        await Promise.all([a, b]);
      }
    }
    const { client, worker } = await bootWorkflows([DupeBranches]);
    const { id } = await client.start(DupeBranches, undefined);

    await worker.drain({ advanceTimers: true });
    const s = await client.getStatus(id);

    expect([s.status, s.error?.name]).toEqual(['failed', 'WorkflowDefinitionError']);
    expect(undone.sort()).toEqual(['a1', 'a2']);
  });

  test('commit in concurrent branches drops only steps that finished before it', async () => {
    const undone: string[] = [];

    @Workflow('commit-branches')
    class CommitBranches implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        const a = (async () => {
          await ctx.step('early', () => 1, { compensate: () => void undone.push('early') });
          await ctx.commit('point');
        })();
        const b = (async () => {
          await ctx.sleep('later', '1m');
          await ctx.step('after', () => 2, { compensate: () => void undone.push('after') });
        })();

        await Promise.all([a, b]);
        ctx.fail('undo');
      }
    }
    const { client, worker } = await bootWorkflows([CommitBranches]);
    const { id } = await client.start(CommitBranches, undefined);

    await worker.drain({ advanceTimers: true });
    expect((await client.getStatus(id)).status).toBe('failed');
    expect(undone).toEqual(['after']);
  });

  test('unnamed sleeps of different lengths in two branches keep their own durations', async () => {
    @Workflow('two-naps')
    class TwoNaps implements WorkflowRunner<void, number[]> {
      async run(ctx: WorkflowContext) {
        const t0 = ctx.now('t0').getTime();

        const branch = async (n: string, ms: number, dur: '5m' | '1h') => {
          await ctx.step(`${n}1`, () => Bun.sleep(ms));
          await ctx.sleep(dur);

          return ctx.now(`woke-${n}`).getTime() - t0;
        };

        return Promise.all([branch('a', 30, '5m'), branch('b', 1, '1h')]);
      }
    }
    const { client, worker } = await bootWorkflows([TwoNaps]);
    const { id } = await client.start(TwoNaps, undefined);

    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toEqual([300_000, 3_600_000]);
  });

  test('changing a schedule takes the lease from a scheduler mid-run (its old-spec save is refused)', async () => {
    @Workflow('leased-tick')
    class LeasedTick implements WorkflowRunner<void, void> {
      async run() {}
    }
    const { client, clock, app } = await bootWorkflows([LeasedTick]);
    const store = app.get(SqlWorkflowStore);

    await client.schedules.upsert({ id: 's', workflow: LeasedTick, every: '1h' });
    clock.advance('1h');
    const [held] = await store.schedules.claim(
      'scheduler-token',
      clock.now(),
      30_000,
      ['leased-tick'],
      1,
    );

    expect(held?.id).toBe('s');
    await client.schedules.upsert({ id: 's', workflow: LeasedTick, every: '10m' });
    const saved = await store.schedules.save(
      's',
      'scheduler-token',
      { nextAt: 1, lastAt: null, fired: 9, bufferedAt: null, lastInstanceId: null },
      clock.now(),
    );

    expect(saved).toBe(false);
    expect((await client.schedules.get('s'))?.every).toBe(600_000);
  });
});

describe('workflows: last edges', () => {
  test('cancelling with a step in flight logs no "outside ctx" warning', async () => {
    const warnings: string[] = [];
    let b = 0;

    @Workflow('in-flight')
    class InFlight implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        await ctx.step('a', () => Bun.sleep(50));
        await ctx.step('b', () => ++b);

        return 'ok';
      }
    }
    const { client, worker } = await bootWorkflows([InFlight], {
      logger: { debug() {}, warn: (m) => void warnings.push(m), error() {} },
    });
    const { id } = await client.start(InFlight, undefined);
    const draining = worker.drain();

    await Bun.sleep(15);
    await client.cancel(id, 'stop');
    await draining;
    await worker.drain();
    expect([(await client.getStatus(id)).status, b, warnings]).toEqual(['cancelled', 0, []]);
  });

  test('retry() from a workflow.failed listener keeps the restarted children', async () => {
    let fail = true;

    @Workflow('napper')
    class Napper implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        await ctx.sleep('nap', '1h');

        return 'ok';
      }
    }
    @Workflow('retried-on-failure')
    class RetriedOnFailure implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        const kid = await ctx.startChild(Napper, undefined, { parentClose: 'terminate' });

        await ctx.step(
          'boom',
          () => {
            if (fail) throw new Error('x');
          },
          { retry: false },
        );

        return kid.result();
      }
    }
    let retried: Promise<unknown> | undefined;
    const t = await bootWorkflows([Napper, RetriedOnFailure], {
      onEvent: (e) => {
        if (e.type === 'workflow.failed' && !retried) {
          fail = false;
          retried = t.client.retry(e.id);
        }
      },
    });
    const { id } = await t.client.start(RetriedOnFailure, undefined);

    await t.worker.drain();
    await retried;
    await t.worker.drain({ advanceTimers: true });
    expect(await t.client.result(id)).toBe('ok');
  });

  test('retry() refuses while an abandoned grandchild runs under a child it would delete', async () => {
    @Workflow('live-grandkid')
    class LiveGrandKid implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.sleep('nap', '1h');
      }
    }
    @Workflow('failing-middle')
    class FailingMiddle implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.startChild(LiveGrandKid, undefined, { id: 'live', parentClose: 'abandon' });
        ctx.fail('middle fails');
      }
    }
    @Workflow('outer')
    class Outer implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.executeChild(FailingMiddle, undefined);
      }
    }
    const { client, worker } = await bootWorkflows([LiveGrandKid, FailingMiddle, Outer]);
    const { id } = await client.start(Outer, undefined);

    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('failed');
    await expect(client.retry(id)).rejects.toThrow('"live"');
    expect((await client.getStatus('live')).status).toBe('suspended');
  });

  test('an unnamed sleep until a time that differs on replay still ends', async () => {
    @Workflow('until-sleep')
    class UntilSleep implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        // Not replay-stable (use ctx.now() or a name for that): the journaled wake time wins.
        await ctx.sleep({
          until: Date.UTC(2026, 0, 1) + 60_000 + Math.floor(Math.random() * 1000),
        });

        return 'woke';
      }
    }
    const { client, worker } = await bootWorkflows([UntilSleep]);
    const { id } = await client.start(UntilSleep, undefined);

    await worker.drain({ advanceTimers: true, maxRounds: 20 });
    expect(await client.result(id, { timeout: 100 })).toBe('woke');
  });
});
