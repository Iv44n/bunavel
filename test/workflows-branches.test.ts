import { afterEach, describe, expect, test } from 'bun:test';
import { Workflow, type WorkflowContext, type WorkflowRunner } from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

afterEach(closeWorkflowApps);

describe('workflows: concurrent branches', () => {
  test('a branch waiting on a signal does not stop its sibling', async () => {
    const calls: string[] = [];

    @Workflow('waiter-and-worker')
    class WaiterAndWorker implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        const waiter = ctx.waitForSignal<string>('go');
        const work = (async () => {
          for (let i = 1; i <= 4; i++)
            await ctx.step(`s${i}`, async () => {
              await Bun.sleep(2);
              calls.push(`s${i}`);
            });

          return 'done';
        })();

        return Promise.all([waiter, work]);
      }
    }
    const { client, worker } = await bootWorkflows([WaiterAndWorker]);
    const { id } = await client.start(WaiterAndWorker, undefined);
    const d = await worker.drain();

    expect([calls, d.executions]).toEqual([['s1', 's2', 's3', 's4'], 1]);
    await client.signal(id, 'go', 'now');
    await worker.drain();
    expect(await client.result(id)).toEqual(['now', 'done']);
  });

  test('the earliest wake time of all branches wins: a sleep is not held up by a long child', async () => {
    @Workflow('long-kid')
    class LongKid implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        await ctx.sleep('long', '6h');

        return 'kid';
      }
    }
    @Workflow('kid-and-nap')
    class KidAndNap implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        const kid = ctx.executeChild(LongKid, undefined);
        const nap = (async () => {
          await ctx.step('b1', () => 1);
          await ctx.sleep('nap', '1m');

          return ctx.step('b2', () => 2);
        })();

        return Promise.all([kid, nap]);
      }
    }
    const { client, worker } = await bootWorkflows([LongKid, KidAndNap]);
    const { id } = await client.start(KidAndNap, undefined);

    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toEqual(['kid', 2]);
    const journal = (await client.getStatus(id, { journal: true })).journal!;
    const b1 = journal.find((e) => e.name === 'b1')!.startedAt.getTime();
    const b2 = journal.find((e) => e.name === 'b2')!.startedAt.getTime();

    expect(b2 - b1).toBe(60_000);
  });

  for (const flaky of [false, true])
    test(`a failed branch still undoes its sibling's steps (first undo ${flaky ? 'retried' : 'fine'})`, async () => {
      const undone: string[] = [];
      let tries = 0;

      @Workflow(`branch-undo-${flaky}`)
      class BranchUndo implements WorkflowRunner<void, void> {
        async run(ctx: WorkflowContext) {
          const chain = async () => {
            for (let i = 1; i <= 12; i++)
              await ctx.step(`a${i}`, () => i, {
                retry: { attempts: 3, backoff: () => 1000 },
                compensate: () => {
                  if (flaky && i === 12 && tries++ === 0) throw new Error('blip');

                  undone.push(`a${i}`);
                },
              });
          };

          const failing = async () => {
            await ctx.step(
              'b1',
              async () => {
                await Bun.sleep(40);
                throw new Error('boom');
              },
              { retry: false },
            );
          };

          await Promise.all([chain(), failing()]);
        }
      }
      const { client, worker } = await bootWorkflows([BranchUndo]);
      const { id } = await client.start(BranchUndo, undefined);

      await worker.drain({ advanceTimers: true });
      expect((await client.getStatus(id)).status).toBe('failed');
      expect(undone).toEqual(Array.from({ length: 12 }, (_, i) => `a${12 - i}`));
    });

  test('unnamed keyed waits in two branches keep their own payloads', async () => {
    @Workflow('keyed-branches')
    class KeyedBranches implements WorkflowRunner<void, string[]> {
      async run(ctx: WorkflowContext) {
        const branch = async (n: string, ms: number) => {
          await ctx.step(`${n}1`, () => Bun.sleep(ms));

          return `${n}:${await ctx.waitForSignal<string>('evt', { key: n })}`;
        };

        return Promise.all([branch('a', 30), branch('b', 1)]);
      }
    }
    const { client, worker } = await bootWorkflows([KeyedBranches]);

    await client.signal({ key: 'b' }, 'evt', 'for-b');
    const { id } = await client.start(KeyedBranches, undefined);

    await worker.drain();
    await client.signal({ key: 'a' }, 'evt', 'for-a');
    await worker.drain();
    expect(await client.result(id)).toEqual(['a:for-a', 'b:for-b']);
  });

  test('handle.result() asked twice answers the same', async () => {
    @Workflow('doubler')
    class Doubler implements WorkflowRunner<number, number> {
      async run(_ctx: WorkflowContext, n: number) {
        return n * 2;
      }
    }
    @Workflow('asks-twice')
    class AsksTwice implements WorkflowRunner<void, number[]> {
      async run(ctx: WorkflowContext) {
        const h = await ctx.startChild(Doubler, 2);

        return [await h.result(), await h.result()];
      }
    }
    const { client, worker } = await bootWorkflows([Doubler, AsksTwice]);
    const { id } = await client.start(AsksTwice, undefined);

    await worker.drain();
    expect(await client.result(id)).toEqual([4, 4]);
  });

  test('a duplicate name still undoes the steps that completed', async () => {
    const undone: string[] = [];

    @Workflow('dupe-undo')
    class DupeUndo implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('a', () => 1, { compensate: () => void undone.push('a') });
        await ctx.step('a', () => 2);
      }
    }
    const { client, worker } = await bootWorkflows([DupeUndo]);
    const { id } = await client.start(DupeUndo, undefined);

    await worker.drain();
    const s = await client.getStatus(id);

    expect([s.status, s.error?.name, undone]).toEqual(['failed', 'WorkflowDefinitionError', ['a']]);
  });

  test('a ctx.now() name too long is refused in run()', async () => {
    @Workflow('long-now')
    class LongNow implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        ctx.now('n'.repeat(600));
      }
    }
    const { client, worker } = await bootWorkflows([LongNow]);
    const { id } = await client.start(LongNow, undefined);

    await worker.drain({ maxRounds: 20 });
    const s = await client.getStatus(id);

    expect([s.status, s.executions]).toEqual(['failed', 1]);
  });

  test("a late heartbeat can't undo a retry's bookkeeping", async () => {
    let attempts = 0;

    @Workflow('hb-retry')
    class HbRetry implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step(
          's',
          async (step) => {
            if (++attempts === 1) {
              setTimeout(() => void step.heartbeat({ late: true }), 30);
              throw new Error('first attempt fails');
            }
          },
          { retry: { attempts: 2, backoff: { delay: '1h', jitter: 'none' } } },
        );
      }
    }
    const { client, worker } = await bootWorkflows([HbRetry]);
    const { id } = await client.start(HbRetry, undefined);

    await worker.drain();
    await Bun.sleep(60);
    const store = (await client.getStatus(id, { journal: true })).journal![0]!;

    expect([store.state, store.attempts, store.wakeAt !== undefined, store.result]).toEqual([
      'pending',
      1,
      true,
      undefined,
    ]);
  });
});

describe('workflows: retry and schedules (round 3)', () => {
  test("retry() deletes a failed child: it runs again only when the parent's replay reaches it", async () => {
    let fail = true;
    let kidRuns = 0;

    @Workflow('late-kid')
    class LateKid implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        return ctx.step(
          'w',
          () => {
            kidRuns++;

            if (fail) throw new Error('down');

            return 'ok';
          },
          { retry: false },
        );
      }
    }
    @Workflow('sleepy-parent')
    class SleepyParent implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        await ctx.sleep('first', '1h');

        return ctx.executeChild(LateKid, undefined, { id: 'the-kid' });
      }
    }
    const { client, worker, clock } = await bootWorkflows([LateKid, SleepyParent]);
    const { id } = await client.start(SleepyParent, undefined);

    await worker.drain({ advanceTimers: true });
    expect([(await client.getStatus(id)).status, kidRuns]).toEqual(['failed', 1]);
    fail = false;
    await client.signal('the-kid', 'noise', 1);
    await client.retry(id);
    await expect(client.getStatus('the-kid')).rejects.toThrow('no workflow instance');
    await worker.drain();
    expect(kidRuns).toBe(1); // the parent sleeps again before it starts the child
    clock.advance('1h');
    await worker.drain();
    expect([await client.result(id), kidRuns]).toEqual(['ok', 2]);
  });

  test('retry() hands back the signals the cleared journal took', async () => {
    let failAfter = true;

    @Workflow('took-signal')
    class TookSignal implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        const v = await ctx.waitForSignal<string>('v');

        await ctx.step(
          'check',
          () => {
            if (failAfter) throw new Error('nope');
          },
          { retry: false },
        );

        return v!;
      }
    }
    const { client, worker } = await bootWorkflows([TookSignal]);
    const { id } = await client.start(TookSignal, undefined);

    await client.signal(id, 'v', 'kept');
    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('failed');
    failAfter = false;
    await client.retry(id);
    await worker.drain();
    expect(await client.result(id)).toBe('kept');
  });

  test('a spec change on a missed: all schedule backfills nothing', async () => {
    @Workflow('daily-tick')
    class DailyTick implements WorkflowRunner<void, void> {
      async run() {}
    }
    const { client, worker, clock } = await bootWorkflows([DailyTick]);

    await client.schedules.upsert({
      id: 's',
      workflow: DailyTick,
      every: '1d',
      missed: 'all',
      overlap: 'allow',
    });
    clock.advance('1d');
    await worker.drain();
    clock.advance('12h');
    await worker.drain();
    await client.schedules.upsert({
      id: 's',
      workflow: DailyTick,
      every: '10m',
      missed: 'all',
      overlap: 'allow',
    });
    clock.advance('10m');
    const d = await worker.drain();

    expect([d.occurrences, (await client.schedules.get('s'))!.fired]).toEqual([1, 2]);
  });

  test('a changed every keeps the creation anchor; an occurrence with another input counts as fired', async () => {
    let n = 0;

    @Workflow('anchored', {
      schedules: [{ id: 'nondet', every: '1h', input: () => ++n }],
    })
    class Anchored implements WorkflowRunner<number, void> {
      async run() {}
    }
    const { client, worker, clock } = await bootWorkflows([Anchored]);

    clock.advance('30m');
    const info = await client.schedules.upsert({ id: 'api', workflow: Anchored, every: '1h' });
    const changed = await client.schedules.upsert({ id: 'api', workflow: Anchored, every: '20m' });

    // Created at 00:30: every 20m from there.
    expect([info.nextAt?.toISOString(), changed.nextAt?.toISOString()]).toEqual([
      '2026-01-01T01:30:00.000Z',
      '2026-01-01T00:50:00.000Z',
    ]);
    // The occurrence at 01:00 already exists with another input (as after a crash).
    await client.start(Anchored, 999, { id: 'nondet@2026-01-01T01:00:00.000Z' });
    clock.set(new Date('2026-01-01T01:00:00Z'));
    await worker.drain();
    const sched = await client.schedules.get('nondet');

    expect(sched?.nextAt?.toISOString()).toBe('2026-01-01T02:00:00.000Z');
  });
});
