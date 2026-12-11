import type { WorkflowSchedules } from '../client/workflow-schedules';
import type { WorkflowEngine } from '../engine/workflow-engine';
import type { ScheduleRecord } from '../interfaces/records.interface';
import { dueOccurrences, nextOccurrence } from '../schedule/schedule-spec';
import { isFinal } from '../workflows.constants';

const CONFIRM_EVERY = 60_000;
const STALE_AFTER = 5 * 60_000;

/**
 * @internal Fires due schedule occurrences of the workflows this process registers. Each
 * schedule is leased while handled, so one worker fires a given occurrence; its instance id is
 * `<scheduleId>@<ISO time>` besides, so a repeat can't start it twice.
 */
export class WorkflowScheduler {
  private lastConfirm = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly engine: WorkflowEngine,
    private readonly schedules: WorkflowSchedules,
    private readonly pollMs: number,
    private readonly leaseMs: number,
  ) {}

  /** Upsert the schedules declared on `@Workflow` (the highest version's). */
  async syncDeclared(): Promise<void> {
    const now = this.engine.clock.now();

    for (const def of this.engine.registry.latest())
      for (const s of def.schedules)
        await this.engine.store.schedules.upsert(
          s.id,
          def.name,
          s.spec,
          'code',
          (anchor) => nextOccurrence(s.spec, now, anchor) ?? null,
          now,
        );
  }

  private declaredIds(): string[] {
    return this.engine.registry.latest().flatMap((d) => d.schedules.map((s) => s.id));
  }

  /** Handle every due schedule now. Resolves how many occurrences were started. */
  async tick(): Promise<number> {
    const { store, clock, registry, options } = this.engine;
    const now = clock.now();

    if (now - this.lastConfirm >= CONFIRM_EVERY) {
      this.lastConfirm = now;
      await store.schedules.confirm(this.declaredIds(), now);
      await store.schedules.removeStale(now - STALE_AFTER, registry.names());
    }

    let started = 0;
    const claimed = await store.schedules.claim(
      this.engine.token,
      now,
      this.leaseMs,
      registry.names(),
      20,
    );

    for (const r of claimed) {
      try {
        started += await this.process(r, now);
      } catch (error) {
        options.logger.error(
          `schedule "${r.id}" failed to fire; it is retried at the next poll`,
          error,
        );
        await store.schedules
          .save(
            r.id,
            this.engine.token,
            {
              nextAt: r.nextAt ?? null,
              lastAt: r.lastAt ?? null,
              fired: r.fired,
              bufferedAt: r.bufferedAt ?? null,
              lastInstanceId: r.lastInstanceId ?? null,
            },
            now,
          )
          .catch(() => {});
      }
    }

    return started;
  }

  private async process(r: ScheduleRecord, now: number): Promise<number> {
    const { store, events } = this.engine;
    const spec = r.spec;
    const grace = Math.max(2 * this.pollMs, 5000);
    let { fired, lastAt, bufferedAt, lastInstanceId } = r;
    let started = 0;

    const open = async () => {
      if (lastInstanceId === undefined) return false;

      const prev = await store.getInstance(lastInstanceId);

      return prev !== undefined && !isFinal(prev.status);
    };

    const full = () => spec.limit !== undefined && fired >= spec.limit;
    let prevOpen = await open();

    if (bufferedAt !== undefined && !prevOpen && !full()) {
      lastInstanceId = (await this.schedules.fire(r, bufferedAt)).id;
      bufferedAt = undefined;
      fired++;
      started++;
      prevOpen = true;
    }

    const due =
      r.nextAt !== undefined && r.nextAt <= now
        ? dueOccurrences(
            spec,
            lastAt ?? r.nextAt - 1,
            now,
            r.createdAt,
            spec.missed === 'all' ? 100 : 1,
          )
        : [];

    for (const at of due) {
      if (full()) break;

      lastAt = at;

      if (spec.missed === 'skip' && now - at > grace) {
        events.emit({ type: 'schedule-skipped', scheduleId: r.id, at, reason: 'missed' });
        continue;
      }

      if (prevOpen) {
        if (spec.overlap === 'skip') {
          events.emit({ type: 'schedule-skipped', scheduleId: r.id, at, reason: 'overlap' });
          continue;
        }

        if (spec.overlap === 'buffer-one') {
          if (bufferedAt !== undefined)
            events.emit({
              type: 'schedule-skipped',
              scheduleId: r.id,
              at: bufferedAt,
              reason: 'buffered',
            });

          bufferedAt = at;
          continue;
        }

        if (spec.overlap === 'cancel-previous' && lastInstanceId !== undefined)
          await this.engine.cancel(
            lastInstanceId,
            `superseded by the occurrence at ${new Date(at).toISOString()}`,
          );
      }

      lastInstanceId = (await this.schedules.fire(r, at)).id;
      fired++;
      started++;
      prevOpen = true;
    }

    const nextAt = full()
      ? null
      : (nextOccurrence(spec, Math.max(now, lastAt ?? now), r.createdAt) ?? null);

    await store.schedules.save(
      r.id,
      this.engine.token,
      {
        nextAt,
        lastAt: lastAt ?? null,
        fired,
        bufferedAt: bufferedAt ?? null,
        lastInstanceId: lastInstanceId ?? null,
      },
      now,
    );

    if (nextAt !== null) this.engine.notify(nextAt);

    return started;
  }
}
