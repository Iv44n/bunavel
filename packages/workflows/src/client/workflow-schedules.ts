import { inject } from '@bunavel/core';
import { WorkflowEngine } from '../engine/workflow-engine';
import { WorkflowError, WorkflowIdConflictError } from '../errors';
import type { ScheduleRecord } from '../interfaces/records.interface';
import type {
  WorkflowScheduleInfo,
  WorkflowScheduleOptions,
} from '../interfaces/schedule.interface';
import type { InputOf, WorkflowRef } from '../interfaces/workflow-context.interface';
import { nextOccurrence, normalizeSchedule, occurrenceId } from '../schedule/schedule-spec';
import { checkId } from '../utils/identifiers';
import { MAX_SCHEDULE_ID_LENGTH } from '../workflows.constants';

/** What `schedules.upsert()` takes. */
export type ScheduleUpsert<W extends WorkflowRef> = Omit<
  WorkflowScheduleOptions<InputOf<W>>,
  'input'
> & {
  id: string;
  workflow: W;
  input?: InputOf<W>;
};

const date = (t: number | undefined) => (t === undefined ? undefined : new Date(t));

function toInfo(r: ScheduleRecord): WorkflowScheduleInfo {
  const s = r.spec;

  return {
    id: r.id,
    workflow: r.workflow,
    cron: s.cron,
    every: s.every,
    tz: s.tz,
    startAt: date(s.startAt),
    endAt: date(s.endAt),
    limit: s.limit,
    missed: s.missed,
    overlap: s.overlap,
    priority: s.priority,
    input: s.input,
    paused: r.paused,
    source: r.source,
    nextAt: date(r.nextAt),
    lastAt: date(r.lastAt),
    fired: r.fired,
    lastInstanceId: r.lastInstanceId,
    createdAt: new Date(r.createdAt),
    updatedAt: new Date(r.updatedAt),
  };
}

/**
 * Schedules kept in the store: `inject(WorkflowSchedules)` or `client.schedules`. Each
 * occurrence starts an instance with the id `<scheduleId>@<ISO time>`, so a time is never
 * started twice. Workers that register the workflow fire its schedules.
 */
export class WorkflowSchedules {
  private readonly engine = inject(WorkflowEngine);
  private readonly store = this.engine.store;

  /** Create or replace a schedule (an unchanged one keeps its progress). */
  async upsert<W extends WorkflowRef>(schedule: ScheduleUpsert<W>): Promise<WorkflowScheduleInfo> {
    const id = checkId(schedule?.id, 'schedule id', MAX_SCHEDULE_ID_LENGTH);
    const { name } = this.engine.registry.resolve(schedule.workflow);
    const { spec } = normalizeSchedule(
      schedule as WorkflowScheduleOptions<unknown>,
      `schedule "${id}"`,
      false,
    );
    const now = this.engine.clock.now();

    await this.store.schedules.upsert(
      id,
      name,
      spec,
      'api',
      (anchor) => nextOccurrence(spec, now, anchor) ?? null,
      now,
      !!schedule.paused,
    );
    this.engine.notify();

    return this.get(id) as Promise<WorkflowScheduleInfo>;
  }

  async get(id: string): Promise<WorkflowScheduleInfo | undefined> {
    const r = await this.store.schedules.get(id);

    return r ? toInfo(r) : undefined;
  }

  async list(workflow?: WorkflowRef): Promise<WorkflowScheduleInfo[]> {
    const name = workflow === undefined ? undefined : this.engine.registry.resolve(workflow).name;

    return (await this.store.schedules.list(name)).map(toInfo);
  }

  remove(id: string): Promise<boolean> {
    return this.store.schedules.remove(id);
  }

  /** Stop firing; occurrences while paused are skipped. */
  async pause(id: string): Promise<boolean> {
    return this.store.schedules.setPaused(id, true, null, this.engine.clock.now());
  }

  /** Fire again from the next occurrence after now. */
  async resume(id: string): Promise<boolean> {
    const r = await this.store.schedules.get(id);

    if (!r) return false;

    const now = this.engine.clock.now();
    const ok = await this.store.schedules.setPaused(
      id,
      false,
      nextOccurrence(r.spec, now, r.createdAt) ?? null,
      now,
    );

    this.engine.notify();

    return ok;
  }

  /** The next `count` occurrences of a schedule (by id) or of options, from now. */
  async preview(schedule: string | WorkflowScheduleOptions<unknown>, count = 5): Promise<Date[]> {
    const now = this.engine.clock.now();
    let spec;
    let anchor = now;
    let after = now;

    if (typeof schedule === 'string') {
      const r = await this.store.schedules.get(schedule);

      if (!r) throw new WorkflowError(`no schedule "${schedule}"`);

      spec = r.spec;
      anchor = r.createdAt;

      if (r.lastAt !== undefined) after = Math.max(after, r.lastAt);
    } else spec = normalizeSchedule(schedule, 'preview()', true).spec;

    const out: Date[] = [];

    for (
      let t = nextOccurrence(spec, after, anchor);
      t !== undefined && out.length < count;
      t = nextOccurrence(spec, t, anchor)
    )
      out.push(new Date(t));

    return out;
  }

  /** Start an occurrence now (outside the schedule's timing and limits). Resolves its id. */
  async trigger(id: string): Promise<{ id: string; created: boolean }> {
    const r = await this.store.schedules.get(id);

    if (!r) throw new WorkflowError(`no schedule "${id}"`);

    return this.fire(r, this.engine.clock.now());
  }

  /** @internal Start the occurrence of `r` at `at`. */
  async fire(r: ScheduleRecord, at: number): Promise<{ id: string; created: boolean }> {
    const occurrence = occurrenceId(r.id, at);
    let input = r.spec.input;

    if (r.spec.dynamicInput) {
      const declared = this.engine.registry.find(r.workflow)?.schedules.find((s) => s.id === r.id);

      if (!declared?.inputFn)
        throw new WorkflowError(
          `schedule "${r.id}" takes its input from a function this process doesn't declare`,
        );

      input = declared.inputFn({ scheduleId: r.id, id: occurrence, at: new Date(at) });
    }

    let id = occurrence;
    let created: boolean;

    try {
      ({ id, created } = await this.engine.create(r.workflow, input, {
        id: occurrence,
        priority: r.spec.priority,
        scheduleId: r.id,
        occurrenceAt: at,
      }));
    } catch (error) {
      // The occurrence exists with another input (an input() that isn't deterministic, fired
      // again after a crash): it was fired; move on.
      if (!(error instanceof WorkflowIdConflictError)) throw error;

      created = false;
    }

    if (created)
      this.engine.events.emit({ type: 'schedule-fired', scheduleId: r.id, instanceId: id, at });

    return { id, created };
  }
}
