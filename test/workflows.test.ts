import { afterEach, describe, expect, test } from 'bun:test';
import { callSignal, inject } from 'bunavel';
import {
  NonRetryableStepError,
  StepFailedError,
  Workflow,
  WorkflowFailedError,
  WorkflowIdConflictError,
  WorkflowSignal,
  type WorkflowContext,
  type WorkflowRunner,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

afterEach(closeWorkflowApps);

class Ledger {
  calls: string[] = [];
}

@Workflow('greet')
class Greet implements WorkflowRunner<{ name: string }, string> {
  private readonly ledger = inject(Ledger);
  async run(ctx: WorkflowContext, input: { name: string }) {
    const a = await ctx.step('hello', () => {
      this.ledger.calls.push('hello');

      return `hello ${input.name}`;
    });
    const b = await ctx.step('shout', () => {
      this.ledger.calls.push('shout');

      return a.toUpperCase();
    });

    return b;
  }
}

describe('workflows: steps and replay', () => {
  test('runs a workflow to completion and journals each step once', async () => {
    const { client, worker, events } = await bootWorkflows([Ledger, Greet]);
    const handle = await client.start(Greet, { name: 'ada' });

    expect(handle.created).toBe(true);
    await worker.drain();
    expect(await handle.result()).toBe('HELLO ADA');
    const status = await client.getStatus(handle.id, { journal: true });

    expect(status.status).toBe('completed');
    expect(status.journal!.map((e) => [e.kind, e.name, e.state])).toEqual([
      ['step', 'hello', 'done'],
      ['step', 'shout', 'done'],
    ]);
    expect(events.map((e) => e.type)).toContain('workflow.completed');
  });

  test('a repeated id with the same input returns the instance; another input conflicts', async () => {
    const { client } = await bootWorkflows([Ledger, Greet]);
    const a = await client.start(Greet, { name: 'x' }, { id: 'same' });
    const b = await client.start(Greet, { name: 'x' }, { id: 'same' });

    expect([a.created, b.created]).toEqual([true, false]);
    await expect(client.start(Greet, { name: 'y' }, { id: 'same' })).rejects.toBeInstanceOf(
      WorkflowIdConflictError,
    );
  });

  test('a stopped worker hands its instance back; the next run replays finished steps from the journal', async () => {
    let crash = true;
    const sideEffects: string[] = [];

    @Workflow('crashy')
    class Crashy implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        const one = await ctx.step('one', () => {
          sideEffects.push('one');

          return 1;
        });

        await ctx.step('two', async ({ signal }) => {
          sideEffects.push('two');

          if (crash)
            await new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason)),
            );

          return 2;
        });

        return `done ${one}`;
      }
    }
    const first = await bootWorkflows([Crashy], {
      worker: { leaseDuration: 300, pollInterval: 20 },
    });
    const { id } = await first.client.start(Crashy, undefined);

    await first.worker.start();
    await Bun.sleep(100);
    expect(sideEffects).toEqual(['one', 'two']);
    crash = false;
    // (A kill -9 mid-step, in another process: workflows-crash.test.ts.)
    await first.worker.stop();
    await first.worker.drain();
    expect(await first.client.result(id)).toBe('done 1');
    expect(sideEffects).toEqual(['one', 'two', 'two']);
  });

  test('retries with backoff persist in the journal; NonRetryableStepError fails at once', async () => {
    let n = 0;

    @Workflow('flaky', { retry: { attempts: 3, backoff: { delay: '10s', jitter: 'none' } } })
    class Flaky implements WorkflowRunner<void, number> {
      async run(ctx: WorkflowContext) {
        return ctx.step('call', ({ attempt }) => {
          n++;

          if (attempt < 3) throw new Error(`boom ${attempt}`);

          return attempt;
        });
      }
    }
    @Workflow('fatal')
    class Fatal implements WorkflowRunner<void, number> {
      async run(ctx: WorkflowContext) {
        return ctx.step('call', () => {
          throw new NonRetryableStepError('no');
        });
      }
    }
    const { client, worker, clock } = await bootWorkflows([Flaky, Fatal]);
    const { id } = await client.start(Flaky, undefined);

    await worker.drain();
    let s = await client.getStatus(id, { journal: true });

    expect(s.status).toBe('suspended');
    expect(s.journal![0]).toMatchObject({ state: 'pending', attempts: 1 });
    expect(s.availableAt!.getTime()).toBe(clock.now() + 10_000);
    clock.advance('10s');
    await worker.drain();
    s = await client.getStatus(id, { journal: true });
    expect(s.journal![0]).toMatchObject({ attempts: 2 });
    expect(s.availableAt!.getTime()).toBe(clock.now() + 20_000);
    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toBe(3);
    expect(n).toBe(3);

    const fatal = await client.start(Fatal, undefined);

    await worker.drain();
    const err = await client.result(fatal.id).catch((e) => e);

    expect(err).toBeInstanceOf(WorkflowFailedError);
    expect((err as WorkflowFailedError).error?.name).toBe('StepFailedError');
  });

  test('a step failure reaches run() as StepFailedError, which it can catch', async () => {
    @Workflow('fallback')
    class Fallback implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        try {
          await ctx.step(
            'primary',
            () => {
              throw new Error('down');
            },
            { retry: false },
          );
        } catch (error) {
          if (!(error instanceof StepFailedError)) throw error;

          return ctx.step('secondary', () => `fallback after ${error.step}`);
        }

        return 'primary';
      }
    }
    const { client, worker } = await bootWorkflows([Fallback]);
    const { id } = await client.start(Fallback, undefined);

    await worker.drain();
    expect(await client.result(id)).toBe('fallback after primary');
  });

  test('the step signal is the call signal', async () => {
    let same = false;

    @Workflow('signal-check')
    class SignalCheck implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('s', ({ signal }) => {
          same = callSignal() === signal;
        });
      }
    }
    const { client, worker } = await bootWorkflows([SignalCheck]);

    await client.start(SignalCheck, undefined);
    await worker.drain();
    expect(same).toBe(true);
  });
});

describe('workflows: sleeps and signals', () => {
  const Approval = new WorkflowSignal<{ ok: boolean }>('approval');

  test('a durable sleep resumes after the clock passes it', async () => {
    @Workflow('sleeper')
    class Sleeper implements WorkflowRunner<void, number> {
      async run(ctx: WorkflowContext) {
        const before = ctx.now().getTime();

        await ctx.sleep('nap', '1h');

        return ctx.now().getTime() - before;
      }
    }
    const { client, worker, clock } = await bootWorkflows([Sleeper]);
    const { id } = await client.start(Sleeper, undefined);

    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('suspended');
    clock.advance('59m');
    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('suspended');
    clock.advance('1m');
    await worker.drain();
    expect(await client.result(id)).toBe(3_600_000);
  });

  test('signals are durable, deduped by id and taken once', async () => {
    @Workflow('approver')
    class Approver implements WorkflowRunner<void, unknown[]> {
      async run(ctx: WorkflowContext) {
        const a = await ctx.waitForSignal(Approval);
        const b = await ctx.waitForSignal(Approval, { timeout: '1h' });

        return [a, b];
      }
    }
    const { client, worker, clock } = await bootWorkflows([Approver]);
    const { id } = await client.start(Approver, undefined);

    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('suspended');
    expect(await client.signal(id, Approval, { ok: true }, { id: 'evt-1' })).toEqual({
      id: 'evt-1',
      created: true,
    });
    expect(await client.signal(id, Approval, { ok: false }, { id: 'evt-1' })).toEqual({
      id: 'evt-1',
      created: false,
    });
    await worker.drain();
    expect((await client.getStatus(id)).status).toBe('suspended');
    clock.advance('1h');
    await worker.drain();
    expect(await client.result(id)).toEqual([{ ok: true }, null]);
  });

  test('a signal sent before the wait is kept; keyed signals reach the waiter on that key', async () => {
    @Workflow('keyed')
    class Keyed implements WorkflowRunner<{ order: string }, unknown> {
      async run(ctx: WorkflowContext, input: { order: string }) {
        return ctx.waitForSignal<{ paid: number }>('paid', { key: input.order });
      }
    }
    const { client, worker } = await bootWorkflows([Keyed]);
    const a = await client.start(Keyed, { order: 'o-1' });
    const b = await client.start(Keyed, { order: 'o-2' });

    await client.signal({ key: 'o-2' }, 'paid', { paid: 2 });
    await worker.drain();
    expect(await client.result(b.id)).toEqual({ paid: 2 });
    expect((await client.getStatus(a.id)).status).toBe('suspended');
    await client.signal({ key: 'o-1' }, 'paid', { paid: 1 });
    await worker.drain();
    expect(await client.result(a.id)).toEqual({ paid: 1 });
  });

  test('waitForAny: a signal or a timer, whichever comes first, journaled once', async () => {
    @Workflow('race')
    class Race implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        return ctx.waitForAny('decision', {
          approved: ctx.signalWait(Approval),
          timedOut: ctx.timer('1d'),
        });
      }
    }
    const { client, worker, clock } = await bootWorkflows([Race]);
    const fast = await client.start(Race, undefined);
    const slow = await client.start(Race, undefined);

    await worker.drain();
    await client.signal(fast.id, Approval, { ok: true });
    await worker.drain();
    expect(await client.result(fast.id)).toEqual({ key: 'approved', value: { ok: true } });
    clock.advance('1d');
    await worker.drain();
    expect(await client.result(slow.id)).toEqual({ key: 'timedOut', value: null });
    // A signal after the timer won doesn't change the journaled answer.
    await client.signal(slow.id, Approval, { ok: true });
    expect((await client.getStatus(slow.id, { journal: true })).journal![0]!.result).toEqual({
      key: 'timedOut',
      value: null,
    });
  });
});
