import { ownList, readMeta } from '@bunavel/core/internal';

const SCHEDULED = Symbol.for('bunavel:scheduled');

export interface CronOptions {
  /** Registry name. Default `ClassName.method`. */
  name?: string;
  /** IANA time zone, e.g. `"UTC"` or `"America/New_York"`. Default: system local. */
  timeZone?: string;
  /** Also run once immediately when the scheduler starts. */
  runOnInit?: boolean;
}

export interface TimerOptions {
  name?: string;
}

export type ScheduledDef =
  | { kind: 'cron'; key: string | symbol; expression: string; options: CronOptions }
  | { kind: 'interval' | 'timeout'; key: string | symbol; ms: number; options: TimerOptions };

type NoArgMethod<This> = (this: This) => unknown;
type WithoutKey<T> = T extends unknown ? Omit<T, 'key'> : never;

function scheduled(def: WithoutKey<ScheduledDef>) {
  return <This>(
    _value: NoArgMethod<This>,
    ctx: ClassMethodDecoratorContext<This, NoArgMethod<This>>,
  ) => {
    ownList<ScheduledDef>(ctx.metadata, SCHEDULED).push({ ...def, key: ctx.name });
  };
}

/** Run on a 5-field cron schedule or nickname (`@hourly`), via Bun's native in-process cron. */
export const Cron = (expression: string, options: CronOptions = {}) =>
  scheduled({ kind: 'cron', expression, options });

/** Run every `ms` milliseconds. */
export const Interval = (ms: number, options: TimerOptions = {}) =>
  scheduled({ kind: 'interval', ms, options });

/** Run once, `ms` milliseconds after the scheduler starts. */
export const Timeout = (ms: number, options: TimerOptions = {}) =>
  scheduled({ kind: 'timeout', ms, options });

export function getScheduled(target: Function): ScheduledDef[] {
  return readMeta<ScheduledDef[]>(target, SCHEDULED) ?? [];
}
