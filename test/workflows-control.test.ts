import { afterEach, describe, expect, test } from 'bun:test';
import {
  ChildWorkflowFailedError,
  Workflow,
  WorkflowFailedError,
  WorkflowStateError,
  type WorkflowContext,
  type WorkflowRunner,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

afterEach(closeWorkflowApps);

describe('workflows: compensation', () => {
  test('compensations run newest first, only after the last commit, then it fails', async () => {
    const log: string[] = [];

    @Workflow('trip')
    class Trip implements WorkflowRunner<{ failAt: string }, void> {
      async run(ctx: WorkflowContext, input: { failAt: string }) {
        const step = (name: string) =>
          ctx.step(
            name,
            () => {
              if (input.failAt === name) throw new Error(`${name} unavailable`);

              log.push(`do ${name}`);

              return name;
            },
            { retry: false, compensate: (r) => void log.push(`undo ${r}`) },
          );

        await step('flight');
        await ctx.commit('paid');
        await step('hotel');
        await step('car');
        await step('tour');
      }
    }
    const { client, worker } = await bootWorkflows([Trip]);
    const { id } = await client.start(Trip, { failAt: 'tour' });

    await worker.drain();
    expect(log).toEqual(['do flight', 'do hotel', 'do car', 'undo car', 'undo hotel']);
    const s = await client.getStatus(id, { journal: true });

    expect(s.status).toBe('failed');
    expect(s.error?.name).toBe('StepFailedError');
    expect(s.journal!.filter((e) => e.kind === 'compensation').map((e) => e.name)).toEqual([
      'hotel',
      'car',
    ]);
  });

  test('a compensation that gives up ends compensation_failed; retry() resumes it', async () => {
    let undoFails = true;
    const log: string[] = [];

    @Workflow('undo-fails')
    class UndoFails implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('a', () => 'a', { compensate: () => void log.push('undo a') });
        await ctx.step('b', () => 'b', {
          retry: 2,
          compensate: () => {
            if (undoFails) throw new Error('undo b broke');

            log.push('undo b');
          },
        });
        ctx.fail('nope');
      }
    }
    const { client, worker } = await bootWorkflows([UndoFails], {
      retry: { backoff: { delay: 5, jitter: 'none' } },
    });
    const { id } = await client.start(UndoFails, undefined);

    await worker.drain({ advanceTimers: true });
    let s = await client.getStatus(id);

    expect(s.status).toBe('compensation_failed');
    expect(s.error?.name).toBe('CompensationFailedError');
    expect(log).toEqual([]);
    undoFails = false;
    await client.retry(id);
    await worker.drain({ advanceTimers: true });
    s = await client.getStatus(id);
    expect(s.status).toBe('failed');
    expect(s.error?.message).toBe('nope');
    expect(log).toEqual(['undo b', 'undo a']);
  });

  test('cancel runs compensations of a suspended instance; terminate skips them', async () => {
    const log: string[] = [];

    @Workflow('wait-then')
    class WaitThen implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('reserve', () => 'r', { compensate: () => void log.push('release') });
        await ctx.waitForSignal('go');
      }
    }
    const { client, worker } = await bootWorkflows([WaitThen]);
    const a = await client.start(WaitThen, undefined);
    const b = await client.start(WaitThen, undefined);

    await worker.drain();
    expect(await client.cancel(a.id, 'user asked')).toEqual({ accepted: true });
    expect(await client.terminate(b.id)).toEqual({ accepted: true });
    await worker.drain();
    expect(log).toEqual(['release']);
    const sa = await client.getStatus(a.id);

    expect([sa.status, sa.error?.name, sa.error?.message]).toEqual([
      'cancelled',
      'WorkflowCancelledError',
      'user asked',
    ]);
    expect((await client.getStatus(b.id)).status).toBe('cancelled');
    expect(await client.cancel(a.id)).toEqual({ accepted: false });
    await expect(client.result(a.id)).rejects.toBeInstanceOf(WorkflowFailedError);
  });

  test('a pending instance is cancelled at once; retry() runs a failed one again from scratch', async () => {
    let fail = true;

    @Workflow('once')
    class Once implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        return ctx.step(
          'x',
          () => {
            if (fail) throw new Error('x');

            return 'ok';
          },
          { retry: false },
        );
      }
    }
    const { client, worker } = await bootWorkflows([Once]);
    const p = await client.start(Once, undefined);

    await client.cancel(p.id);
    expect((await client.getStatus(p.id)).status).toBe('cancelled');
    const f = await client.start(Once, undefined);

    await worker.drain();
    expect((await client.getStatus(f.id)).status).toBe('failed');
    await expect(client.retry(p.id + 'nope')).rejects.toThrow();
    fail = false;
    await client.retry(f.id);
    await worker.drain();
    expect(await client.result(f.id)).toBe('ok');
    await expect(client.retry(f.id)).rejects.toBeInstanceOf(WorkflowStateError);
  });

  test('a workflow timeout fails it after compensations', async () => {
    const log: string[] = [];

    @Workflow('slow', { timeout: '1h' })
    class Slow implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('a', () => 1, { compensate: () => void log.push('undo a') });
        await ctx.sleep('long', '1d');
      }
    }
    const { client, worker, clock } = await bootWorkflows([Slow]);
    const { id } = await client.start(Slow, undefined);

    await worker.drain();
    expect((await client.getStatus(id)).availableAt!.getTime()).toBe(clock.now() + 3_600_000);
    clock.advance('1h');
    await worker.drain();
    const s = await client.getStatus(id);

    expect([s.status, s.error?.name]).toEqual(['failed', 'WorkflowTimeoutError']);
    expect(log).toEqual(['undo a']);
  });
});

describe('workflows: children', () => {
  @Workflow('child')
  class Child implements WorkflowRunner<{ n: number; fail?: boolean }, number> {
    async run(ctx: WorkflowContext, input: { n: number; fail?: boolean }) {
      await ctx.sleep('think', '1m');

      if (input.fail) ctx.fail('child failed');

      return input.n * 2;
    }
  }

  test('executeChild waits for the child; parallel children with Promise.all', async () => {
    @Workflow('parent')
    class Parent implements WorkflowRunner<void, number[]> {
      async run(ctx: WorkflowContext) {
        const one = await ctx.executeChild(Child, { n: 1 });
        const many = await Promise.all([2, 3, 4].map((n) => ctx.executeChild(Child, { n })));

        return [one, ...many];
      }
    }
    const { client, worker } = await bootWorkflows([Child, Parent]);
    const { id } = await client.start(Parent, undefined);

    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toEqual([2, 4, 6, 8]);
    const s = await client.getStatus(id, { children: true });

    // Implicit ids: `<parent>:<workflow>:<hash of the input>`, whatever order they start in.
    expect(s.children).toHaveLength(4);

    for (const c of s.children!) expect(c.id).toMatch(new RegExp(`^${id}:child:[0-9a-f]+$`));
  });

  test('a failed child rejects with ChildWorkflowFailedError', async () => {
    let caught: unknown;

    @Workflow('parent-catch')
    class ParentCatch implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        try {
          await ctx.executeChild(Child, { n: 1, fail: true });
        } catch (error) {
          caught = error;

          return 'handled';
        }

        return 'no';
      }
    }
    const { client, worker } = await bootWorkflows([Child, ParentCatch]);
    const { id } = await client.start(ParentCatch, undefined);

    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toBe('handled');
    expect(caught).toBeInstanceOf(ChildWorkflowFailedError);
  });

  test('parentClose: cancel, terminate and abandon when the parent ends', async () => {
    @Workflow('spawner')
    class Spawner implements WorkflowRunner<void, string[]> {
      async run(ctx: WorkflowContext) {
        const a = await ctx.startChild(Child, { n: 1 }, { id: 'c-cancel' });
        const b = await ctx.startChild(
          Child,
          { n: 2 },
          { id: 'c-terminate', parentClose: 'terminate' },
        );
        const c = await ctx.startChild(
          Child,
          { n: 3 },
          { id: 'c-abandon', parentClose: 'abandon' },
        );

        return [a.id, b.id, c.id];
      }
    }
    const { client, worker } = await bootWorkflows([Child, Spawner]);
    const { id } = await client.start(Spawner, undefined);

    await worker.drain();
    expect(await client.result(id)).toEqual(['c-cancel', 'c-terminate', 'c-abandon']);
    await worker.drain();
    expect((await client.getStatus('c-cancel')).status).toBe('cancelled');
    expect((await client.getStatus('c-terminate')).status).toBe('cancelled');
    expect((await client.getStatus('c-abandon')).status).toBe('suspended');
  });

  test('waitForAny over a child handle and a timer', async () => {
    @Workflow('any-child')
    class AnyChild implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        const child = await ctx.startChild(Child, { n: 5 });

        return ctx.waitForAny('first', { child, timeout: ctx.timer('1h') });
      }
    }
    const { client, worker } = await bootWorkflows([Child, AnyChild]);
    const { id } = await client.start(AnyChild, undefined);

    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toEqual({ key: 'child', value: 10 });
  });
});

describe('workflows: determinism and versions', () => {
  test('a renamed step fails the instance with WorkflowNonDeterminismError once run() returns', async () => {
    let rename = false;
    const ran: string[] = [];

    @Workflow('evolving')
    class Evolving implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step(rename ? 'renamed' : 'first', () => void ran.push('first'));
        await ctx.sleep('pause', '1m');
        await ctx.step('after', () => void ran.push('after'));
      }
    }
    const { client, worker, clock } = await bootWorkflows([Evolving]);
    const { id } = await client.start(Evolving, undefined);

    await worker.drain();
    rename = true;
    clock.advance('1m');
    await worker.drain();
    const s = await client.getStatus(id);

    expect([s.status, s.error?.name]).toEqual(['failed', 'WorkflowNonDeterminismError']);
    // The journal is keyed by name: the renamed step is new and runs; the leftover entry
    // ("first", never asked for) fails the instance when run() returns.
    expect(ran).toEqual(['first', 'first', 'after']);
  });

  test('duplicate step names are refused', async () => {
    @Workflow('dupes')
    class Dupes implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('same', () => 1);
        await ctx.step('same', () => 2);
      }
    }
    const { client, worker } = await bootWorkflows([Dupes]);
    const { id } = await client.start(Dupes, undefined);

    await worker.drain();
    expect((await client.getStatus(id)).error?.name).toBe('WorkflowDefinitionError');
  });

  test('ctx inside a step function is refused', async () => {
    @Workflow('nested')
    class Nested implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('outer', () => ctx.step('inner', () => 1), { retry: false });
      }
    }
    const { client, worker } = await bootWorkflows([Nested]);
    const { id } = await client.start(Nested, undefined);

    await worker.drain();
    const s = await client.getStatus(id);

    expect(s.error?.cause?.name).toBe('WorkflowDefinitionError');
  });

  test('now(), random() and uuid() are the same on every replay', async () => {
    const seen: unknown[] = [];

    @Workflow('stable')
    class Stable implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        const values = [ctx.now().getTime(), ctx.random(), ctx.uuid()];

        await ctx.step('record', () => void seen.push(values));
        await ctx.sleep('s', '1m');
        seen.push([ctx.now().getTime(), ctx.random(), ctx.uuid()].slice(0, 0).concat(values));
      }
    }
    const { client, worker } = await bootWorkflows([Stable]);

    await client.start(Stable, undefined);
    await worker.drain({ advanceTimers: true });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(seen[0]);
  });

  test('instances keep their version: a worker claims only versions it registers', async () => {
    @Workflow('versioned', { version: 1 })
    class V1 implements WorkflowRunner<void, string> {
      async run(ctx: WorkflowContext) {
        await ctx.sleep('s', '1m');

        return 'v1';
      }
    }
    @Workflow('versioned', { version: 2 })
    class V2 implements WorkflowRunner<void, string> {
      async run() {
        return 'v2';
      }
    }
    const both = await bootWorkflows([V1, V2]);
    const old = await both.client.start('versioned', undefined, { version: 1 });
    const latest = await both.client.start('versioned', undefined);

    await both.worker.drain();
    expect(await both.client.result(latest.id)).toBe('v2');
    expect((await both.client.getStatus(old.id)).version).toBe(1);
    both.clock.advance('1m');
    await both.worker.drain();
    expect(await both.client.result(old.id)).toBe('v1');
  });
});
