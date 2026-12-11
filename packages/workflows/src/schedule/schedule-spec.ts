import type { ScheduleSpec } from '../interfaces/records.interface';
import type { ScheduleOccurrence, WorkflowScheduleOptions } from '../interfaces/schedule.interface';
import { toCount, toMs } from '../utils/to-ms';
import { MAX_PRIORITY } from '../workflows.constants';
import { nextCron, parseCron, type CronExpression } from './cron';

/** @internal A schedule's stored spec, plus a declared schedule's input function. */
export interface NormalizedSchedule {
  spec: ScheduleSpec;
  inputFn: ((occurrence: ScheduleOccurrence) => unknown) | undefined;
}

const MISSED = ['skip', 'once', 'all'];
const OVERLAP = ['skip', 'allow', 'cancel-previous', 'buffer-one'];

function time(value: Date | number | string | undefined, what: string): number | undefined {
  if (value === undefined) return undefined;

  const t =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);

  if (!Number.isFinite(t)) throw new TypeError(`${what} must be a Date, epoch ms or ISO string`);

  return t;
}

export function checkPriority(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null) return undefined;

  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_PRIORITY
  )
    throw new RangeError(
      `${what} must be an integer from 1 to ${MAX_PRIORITY}, got ${String(value)}`,
    );

  return value;
}

/** Validate schedule options (a function `input` only where `allowInputFn`). */
export function normalizeSchedule(
  o: WorkflowScheduleOptions<unknown>,
  what: string,
  allowInputFn: boolean,
): NormalizedSchedule {
  if (typeof o !== 'object' || o === null) throw new TypeError(`${what} must be an object`);

  if ((o.cron === undefined) === (o.every === undefined))
    throw new TypeError(`${what}: give exactly one of cron or every`);

  const tz = o.tz ?? 'UTC';

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
  } catch {
    throw new RangeError(`${what}: unknown time zone "${tz}"`);
  }

  const spec: ScheduleSpec = {
    tz,
    missed: o.missed ?? 'skip',
    overlap: o.overlap ?? 'skip',
  };

  if (o.cron !== undefined) {
    try {
      parseCron(o.cron, tz);
    } catch (error) {
      throw new TypeError(`${what}: ${(error as Error).message}`, { cause: error });
    }

    spec.cron = o.cron;
  } else spec.every = toMs(o.every!, `${what}.every`);

  if (!MISSED.includes(spec.missed))
    throw new TypeError(`${what}.missed must be skip, once or all`);

  if (!OVERLAP.includes(spec.overlap))
    throw new TypeError(`${what}.overlap must be skip, allow, cancel-previous or buffer-one`);

  if (spec.missed === 'all' && spec.overlap !== 'allow')
    throw new TypeError(`${what}: missed: 'all' needs overlap: 'allow'`);

  const startAt = time(o.startAt, `${what}.startAt`);
  const endAt = time(o.endAt, `${what}.endAt`);

  if (startAt !== undefined) spec.startAt = startAt;

  if (endAt !== undefined) spec.endAt = endAt;

  if (startAt !== undefined && endAt !== undefined && endAt < startAt)
    throw new RangeError(`${what}: endAt is before startAt`);

  if (o.limit !== undefined) spec.limit = toCount(o.limit, `${what}.limit`, 1);

  const priority = checkPriority(o.priority, `${what}.priority`);

  if (priority !== undefined) spec.priority = priority;

  let inputFn: NormalizedSchedule['inputFn'];

  if (typeof o.input === 'function') {
    if (!allowInputFn)
      throw new TypeError(
        `${what}.input: a function input works on schedules declared on @Workflow only`,
      );

    inputFn = o.input as NormalizedSchedule['inputFn'];
    spec.dynamicInput = true;
  } else if (o.input !== undefined) {
    spec.input = JSON.parse(JSON.stringify(o.input));
  }

  return { spec, inputFn };
}

const cronCache = new Map<string, CronExpression>();

function cronOf(spec: ScheduleSpec): CronExpression {
  const key = `${spec.tz}\u0000${spec.cron}`;
  let cron = cronCache.get(key);

  if (!cron) {
    cron = parseCron(spec.cron!, spec.tz);

    if (cronCache.size > 1000) cronCache.clear();

    cronCache.set(key, cron);
  }

  return cron;
}

/**
 * The first occurrence strictly after `after`, within `startAt`/`endAt`, or undefined.
 * `anchor` is where an `every` schedule without `startAt` counts from (its creation).
 */
export function nextOccurrence(
  spec: ScheduleSpec,
  after: number,
  anchor: number,
): number | undefined {
  let t: number | undefined;

  if (spec.every !== undefined) {
    const base = spec.startAt ?? anchor + spec.every;

    t = after < base ? base : base + (Math.floor((after - base) / spec.every) + 1) * spec.every;
  } else {
    const from = spec.startAt !== undefined && after < spec.startAt ? spec.startAt - 1 : after;

    t = nextCron(cronOf(spec), from);
  }

  if (t === undefined || (spec.endAt !== undefined && t > spec.endAt)) return undefined;

  return t;
}

const WINDOWS = [60_000, 3_600_000, 86_400_000, 32 * 86_400_000, 366 * 86_400_000, Infinity];

/**
 * The latest `want` occurrences in (after, now], oldest first. Searched in growing windows
 * back from `now`, so a long downtime on a per-second cron costs a window's worth of steps.
 */
export function dueOccurrences(
  spec: ScheduleSpec,
  after: number,
  now: number,
  anchor: number,
  want: number,
): number[] {
  for (const w of WINDOWS) {
    const start = Math.max(after, now - w);
    const list: number[] = [];

    for (let t = nextOccurrence(spec, start, anchor); t !== undefined && t <= now;) {
      list.push(t);

      if (list.length > want * 2 + 64) list.splice(0, list.length - want);

      t = nextOccurrence(spec, t, anchor);
    }

    if (list.length >= want || start === after) return list.slice(-want);
  }

  return [];
}

/** `<scheduleId>@<ISO time>`. */
export function occurrenceId(scheduleId: string, at: number): string {
  return `${scheduleId}@${new Date(at).toISOString()}`;
}
