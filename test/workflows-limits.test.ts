import { afterEach, describe, expect, test } from 'bun:test';
import { Workflow, type WorkflowContext, type WorkflowRunner } from 'bunavel/workflows';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

afterEach(closeWorkflowApps);

describe('workflows: concurrency, rate limits and priority', () => {
  test('a concurrency limit per key caps executions running at once', async () => {
    let running = 0;
    let peak = 0;
    const peakByKey = new Map<string, number>();
    const runningByKey = new Map<string, number>();

    @Workflow('limited', { concurrency: { limit: 2, key: (i: { tenant: string }) => i.tenant } })
    class Limited implements WorkflowRunner<{ tenant: string }, void> {
      async run(ctx: WorkflowContext, input: { tenant: string }) {
        await ctx.step('work', async () => {
          running++;
          runningByKey.set(input.tenant, (runningByKey.get(input.tenant) ?? 0) + 1);
          peak = Math.max(peak, running);
          peakByKey.set(
            input.tenant,
            Math.max(peakByKey.get(input.tenant) ?? 0, runningByKey.get(input.tenant)!),
          );
          await Bun.sleep(15);
          running--;
          runningByKey.set(input.tenant, runningByKey.get(input.tenant)! - 1);
        });
      }
    }
    const { client, worker } = await bootWorkflows([Limited], {
      worker: { concurrency: 10, autoStart: false },
    });

    for (let i = 0; i < 6; i++) await client.start(Limited, { tenant: i % 2 ? 'a' : 'b' });

    await worker.drain();
    expect(peakByKey.get('a')).toBe(2);
    expect(peakByKey.get('b')).toBe(2);
    expect(peak).toBe(4);
    expect((await client.list({ status: 'completed' })).items).toHaveLength(6);
  });

  test('a rate limit admits max executions per window; the rest wait for the next', async () => {
    const at: number[] = [];

    @Workflow('rated', { rateLimit: { max: 2, duration: '1m' } })
    class Rated implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.step('s', () => void at.push(ctx.workflow.length));
      }
    }
    const { client, worker, clock } = await bootWorkflows([Rated]);

    for (let i = 0; i < 5; i++) await client.start(Rated, undefined);

    await worker.drain();
    expect(at).toHaveLength(2);
    clock.advance('1m');
    await worker.drain();
    expect(at).toHaveLength(4);
    await worker.drain({ advanceTimers: true });
    expect(at).toHaveLength(5);
  });

  test('lower priority values run first; unset runs before any set', async () => {
    const order: string[] = [];

    @Workflow('prio')
    class Prio implements WorkflowRunner<string, void> {
      async run(ctx: WorkflowContext, name: string) {
        await ctx.step('s', () => void order.push(name));
      }
    }
    const { client, worker } = await bootWorkflows([Prio], {
      worker: { concurrency: 1, autoStart: false },
    });

    await client.start(Prio, 'p5', { priority: 5 });
    await client.start(Prio, 'p1', { priority: 1 });
    await client.start(Prio, 'none');
    await client.start(Prio, 'p3', { priority: 3 });
    await worker.drain();
    expect(order).toEqual(['none', 'p1', 'p3', 'p5']);
  });
});

describe('workflows: schedules', () => {
  test('a declared cron schedule fires each occurrence once, with a deterministic id', async () => {
    const seen: string[] = [];

    @Workflow('hourly', {
      schedules: [{ id: 'hourly-report', cron: '0 * * * *', input: (o) => o.at.toISOString() }],
    })
    class Hourly implements WorkflowRunner<string, void> {
      async run(ctx: WorkflowContext, at: string) {
        seen.push(`${ctx.schedule?.id}|${at}`);
      }
    }
    const { client, worker, clock } = await bootWorkflows([Hourly]);
    const info = await client.schedules.get('hourly-report');

    expect(info?.nextAt?.toISOString()).toBe('2026-01-01T01:00:00.000Z');
    clock.advance('1h');
    await worker.drain();
    await worker.drain();
    expect(seen).toEqual(['hourly-report@2026-01-01T01:00:00.000Z|2026-01-01T01:00:00.000Z']);
    expect((await client.schedules.get('hourly-report'))?.fired).toBe(1);
  });

  test('missed: skip starts none of the missed, once starts the latest, all starts each', async () => {
    const fired: Record<string, string[]> = { skip: [], once: [], all: [] };

    @Workflow('tick')
    class Tick implements WorkflowRunner<string, void> {
      async run(ctx: WorkflowContext, kind: string) {
        fired[kind]!.push(ctx.schedule!.at.toISOString().slice(11, 16));
      }
    }
    const { client, worker, clock } = await bootWorkflows([Tick]);

    for (const missed of ['skip', 'once', 'all'] as const)
      await client.schedules.upsert({
        id: `every-10m-${missed}`,
        workflow: Tick,
        cron: '*/10 * * * *',
        missed,
        overlap: 'allow',
        input: missed,
      });

    clock.advance('35m'); // 00:10, 00:20, 00:30 came due while "down"
    await worker.drain();
    expect(fired).toEqual({ skip: [], once: ['00:30'], all: ['00:10', '00:20', '00:30'] });
    clock.advance('5m'); // 00:40 on time
    await worker.drain();
    expect(fired.skip).toEqual(['00:40']);
  });

  test('overlap: skip, buffer-one and cancel-previous', async () => {
    @Workflow('long-job')
    class LongJob implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        await ctx.sleep('work', '90s');
      }
    }
    const { client, worker, clock, events } = await bootWorkflows([LongJob]);

    for (const overlap of ['skip', 'buffer-one', 'cancel-previous'] as const)
      await client.schedules.upsert({ id: overlap, workflow: LongJob, every: '1m', overlap });

    for (let i = 0; i < 6; i++) {
      clock.advance('30s');
      await worker.drain();
    }

    const list = async (sid: string) =>
      (await client.list({ workflow: 'long-job', limit: 100 })).items
        .filter((i) => i.scheduleId === sid)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((i) => `${i.id.slice(i.id.indexOf('@') + 15, i.id.indexOf('@') + 20)}:${i.status}`);

    // skip: 00:01 runs until 00:02:30; 00:02 skipped; 00:03 starts.
    expect(await list('skip')).toEqual(['01:00:completed', '03:00:suspended']);
    // buffer-one: 00:02 held, then started once 00:01 ended (at 00:03's tick); 00:03 held.
    expect(await list('buffer-one')).toEqual(['01:00:completed', '02:00:suspended']);
    // cancel-previous: each new occurrence cancels the one before.
    expect(await list('cancel-previous')).toEqual([
      '01:00:cancelled',
      '02:00:cancelled',
      '03:00:suspended',
    ]);
    expect(events.some((e) => e.type === 'schedule-skipped' && e.reason === 'overlap')).toBe(true);
  });

  test('pause, resume, preview, trigger, limit and remove', async () => {
    const runs: string[] = [];

    @Workflow('daily')
    class Daily implements WorkflowRunner<void, void> {
      async run(ctx: WorkflowContext) {
        runs.push(ctx.id);
      }
    }
    const { client, worker, clock } = await bootWorkflows([Daily]);

    await client.schedules.upsert({
      id: 'd',
      workflow: Daily,
      cron: '0 9 * * *',
      tz: 'America/New_York',
      limit: 2,
    });
    expect((await client.schedules.preview('d', 2)).map((d) => d.toISOString())).toEqual([
      '2026-01-01T14:00:00.000Z',
      '2026-01-02T14:00:00.000Z',
    ]);
    expect(
      (await client.schedules.preview({ cron: '*/20 * * * * *' }, 3)).map((d) =>
        d.toISOString().slice(17, 19),
      ),
    ).toEqual(['20', '40', '00']);
    await client.schedules.pause('d');
    clock.advance('1d');
    await worker.drain();
    expect(runs).toEqual([]);
    await client.schedules.resume('d');
    const triggered = await client.schedules.trigger('d');

    expect(triggered.id).toBe('d@2026-01-02T00:00:00.000Z');
    await worker.drain();

    for (const day of ['2026-01-02', '2026-01-03', '2026-01-04']) {
      clock.set(new Date(`${day}T14:00:00Z`));
      await worker.drain();
    }

    expect(runs).toEqual([
      'd@2026-01-02T00:00:00.000Z',
      'd@2026-01-02T14:00:00.000Z',
      'd@2026-01-03T14:00:00.000Z',
    ]);
    expect((await client.schedules.get('d'))?.nextAt).toBeUndefined();
    expect(await client.schedules.remove('d')).toBe(true);
    expect(await client.schedules.list()).toEqual([]);
  });
});
