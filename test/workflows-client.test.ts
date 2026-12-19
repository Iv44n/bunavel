import { afterEach, describe, expect, test } from 'bun:test';
import { Injectable } from 'bunavel';
import { EventsModule, OnEvent } from 'bunavel/events';
import { Test } from 'bunavel/testing';
import {
  ManualWorkflowClock,
  StepFailedError,
  Workflow,
  WorkflowClient,
  WorkflowSignal,
  WorkflowWorker,
  WorkflowFailedError,
  WorkflowResultTimeoutError,
  WorkflowStateError,
  WorkflowsModule,
  type WorkflowContext,
  type WorkflowEvent,
  type WorkflowRunner,
} from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

afterEach(closeWorkflowApps);

@Workflow('echo')
class Echo implements WorkflowRunner<string, string> {
  async run(ctx: WorkflowContext, input: string) {
    ctx.setStatus({ stage: 'echoing' });

    return ctx.step('echo', () => input);
  }
}

describe('workflows: client', () => {
  test('startAndWait with a background worker; result() timeout leaves it running', async () => {
    @Workflow('waits')
    class Waits implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.waitForSignal('never');
      }
    }
    const { client } = await bootWorkflows([Echo, Waits], { worker: { pollInterval: 20 } });

    expect(await client.startAndWait(Echo, 'hi', {}, { timeout: '5s' })).toBe('hi');
    const { id } = await client.start(Waits, undefined);
    const err = await client.result(id, { timeout: 50 }).catch((e) => e);

    expect(err).toBeInstanceOf(WorkflowResultTimeoutError);
    expect((await client.getStatus(id)).status).toBe('suspended');
  });

  test('getStatus, list with filters and cursors, delete and purge', async () => {
    const { client, worker, clock } = await bootWorkflows([Echo]);

    for (let i = 0; i < 5; i++) await client.start(Echo, `m${i}`, { id: `e${i}` });

    await worker.drain();
    const s = await client.getStatus('e0', { journal: true });

    expect(s).toMatchObject({
      status: 'completed',
      output: 'm0',
      customStatus: { stage: 'echoing' },
      executions: 1,
    });
    const page1 = await client.list({ workflow: 'echo', limit: 2 });
    const page2 = await client.list({ workflow: 'echo', limit: 2, cursor: page1.nextCursor });
    const page3 = await client.list({ workflow: 'echo', limit: 2, cursor: page2.nextCursor });

    expect([...page1.items, ...page2.items, ...page3.items].map((i) => i.id).sort()).toEqual([
      'e0',
      'e1',
      'e2',
      'e3',
      'e4',
    ]);
    expect(page3.nextCursor).toBeUndefined();
    expect(await client.delete('e0')).toBe(true);
    expect(await client.delete('e0')).toBe(false);
    clock.advance('2d');
    await client.start(Echo, 'fresh', { id: 'fresh' });
    expect(await client.purge({ olderThan: '1d' })).toMatchObject({ instances: 4 });
    expect((await client.list()).items.map((i) => i.id)).toEqual(['fresh']);
    await expect(client.delete('fresh')).rejects.toBeInstanceOf(WorkflowStateError);
    expect(await client.delete('fresh', { force: true })).toBe(true);
  });

  test('signal match filters payloads; heartbeats survive a retry as progress', async () => {
    const progressSeen: unknown[] = [];

    @Workflow('matcher')
    class Matcher implements WorkflowRunner<void, unknown> {
      async run(ctx: WorkflowContext) {
        const big = await ctx.waitForSignal<number>('n', { match: (n) => n > 10 });
        const done = await ctx.step(
          'batch',
          async ({ attempt, progress, heartbeat }) => {
            progressSeen.push(progress);
            await heartbeat({ processed: attempt * 10 });

            if (attempt === 1) throw new Error('crashed mid-batch');

            return progress;
          },
          { retry: { attempts: 2, backoff: { delay: 1 } } },
        );

        return { big, done };
      }
    }
    const { client, worker } = await bootWorkflows([Matcher]);
    const { id } = await client.start(Matcher, undefined);

    await client.signal(id, 'n', 3);
    await client.signal(id, 'n', 42);
    await worker.drain({ advanceTimers: true });
    expect(await client.result(id)).toEqual({ big: 42, done: { processed: 10 } });
    expect(progressSeen).toEqual([undefined, { processed: 10 }]);
  });

  test('step timeout and heartbeat timeout fail attempts', async () => {
    @Workflow('timeouts')
    class Timeouts implements WorkflowRunner<void, string[]> {
      async run(ctx: WorkflowContext) {
        const out: string[] = [];

        for (const [name, options] of [
          ['slow', { timeout: 20 }],
          ['silent', { heartbeatTimeout: 20 }],
        ] as const) {
          try {
            await ctx.step(name, () => Bun.sleep(1000), { ...options, retry: false });
          } catch (error) {
            out.push((error as StepFailedError).lastError.name);
          }
        }

        return out;
      }
    }
    const { client, worker } = await bootWorkflows([Timeouts]);
    const { id } = await client.start(Timeouts, undefined);

    await worker.drain();
    expect(await client.result(id)).toEqual(['StepTimeoutError', 'StepHeartbeatTimeoutError']);
  });

  test('events reach onEvent and @bunavel/events listeners', async () => {
    const heard: string[] = [];

    @Injectable()
    class Listener {
      @OnEvent('workflows.workflow.completed')
      done(e: WorkflowEvent) {
        heard.push(`${e.type}:${(e as { id: string }).id}`);
      }
    }
    const { client, worker, events } = await bootWorkflows([Echo, Listener], {}, [
      EventsModule.forRoot(),
    ]);
    const { id } = await client.start(Echo, 'x');

    await worker.drain();
    expect(heard).toEqual([`workflow.completed:${id}`]);
    expect(events.map((e) => e.type)).toEqual([
      'workflow.started',
      'custom-status',
      'step.completed',
      'workflow.completed',
    ]);
  });

  test('failed instances reject result() with WorkflowFailedError carrying the error', async () => {
    @Workflow('fails')
    class Fails implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        ctx.fail('bad input');
      }
    }
    const { client, worker } = await bootWorkflows([Fails]);
    const { id } = await client.start(Fails, undefined);

    await worker.drain();
    const err = (await client.result(id).catch((e) => e)) as WorkflowFailedError;

    expect([err.status, err.error?.name, err.error?.message]).toEqual([
      'failed',
      'WorkflowFailure',
      'bad input',
    ]);
  });

  test('production refuses the in-memory store unless allowed', () => {
    const env = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      expect(() => WorkflowsModule.forRoot({})).toThrow('no store in production');
      expect(() => WorkflowsModule.forRoot({ allowInMemoryStorage: true })).not.toThrow();
    } finally {
      process.env.NODE_ENV = env;
    }
  });
});

describe('workflows: testing helpers', () => {
  test('Test.createTestingModule + ManualWorkflowClock + drain({ advanceTimers })', async () => {
    const Approval = new WorkflowSignal<{ approved: boolean }>('approval');

    @Workflow('reviewed', {
      schedules: [{ id: 'nightly-review', cron: '0 0 * * *', input: 'nightly' }],
    })
    class Reviewed implements WorkflowRunner<string, string> {
      async run(ctx: WorkflowContext, who: string) {
        const ok = await ctx.waitForSignal(Approval);

        await ctx.sleep('cool-off', '1h');

        return `${who}: ${ok?.approved ? 'approved' : 'rejected'}`;
      }
    }
    const clock = new ManualWorkflowClock();
    const app = await Test.createTestingModule({
      imports: [
        WorkflowsModule.forRoot({
          clock,
          worker: false,
          logger: { debug() {}, warn() {}, error() {} },
        }),
      ],
      providers: [Reviewed],
    }).compile();

    try {
      const workflows = app.get(WorkflowClient);
      const worker = app.get(WorkflowWorker);
      const { id } = await workflows.start(Reviewed, 'ada');

      await worker.drain();
      await workflows.signal(id, Approval, { approved: true });
      await worker.drain({ advanceTimers: true });
      expect(await workflows.result(id)).toBe('ada: approved');
      // Schedules fire as the clock passes them.
      clock.set(new Date('2026-01-02T00:00:00Z'));
      await worker.drain();
      const nightly = await workflows.getStatus('nightly-review@2026-01-02T00:00:00.000Z');

      expect(nightly.status).toBe('suspended');
    } finally {
      await app.close();
    }
  });
});
