/**
 * Cron on `Bun.cron.parse()` (5 fields, names, nicknames, POSIX day matching, time zones),
 * extended with an optional leading seconds field: a 6-field expression's minute part is
 * matched by Bun and its seconds by this file.
 */
export interface CronExpression {
  readonly expression: string;
  /** The 5-field part Bun parses. */
  readonly minutes: string;
  /** Sorted seconds of each matching minute (`[0]` for a 5-field expression). */
  readonly seconds: readonly number[];
  readonly tz: string;
}

function parseSeconds(field: string, expression: string): number[] {
  const out = new Set<number>();

  for (const part of field.split(',')) {
    const m = /^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);

    if (!m) throw new Error(`cron "${expression}": bad seconds field "${field}"`);

    const step = m[4] === undefined ? 1 : Number(m[4]);
    let from = 0;
    let to = 59;

    if (m[1] !== '*') {
      from = Number(m[2]);
      to = m[3] === undefined ? (m[4] === undefined ? from : 59) : Number(m[3]);
    }

    if (step < 1 || from > 59 || to > 59 || from > to)
      throw new Error(`cron "${expression}": bad seconds field "${field}"`);

    for (let s = from; s <= to; s += step) out.add(s);
  }

  return [...out].sort((a, b) => a - b);
}

/** Parse and check a 5- or 6-field expression (throws an Error naming it). */
export function parseCron(expression: string, tz: string): CronExpression {
  if (typeof expression !== 'string' || expression.trim() === '')
    throw new TypeError('cron must be a non-empty string');

  const fields = expression.trim().split(/\s+/);
  let minutes = expression.trim();
  let seconds = [0];

  if (fields.length === 6) {
    seconds = parseSeconds(fields[0]!, expression);
    minutes = fields.slice(1).join(' ');
  } else if (fields.length !== 5 && !(fields.length === 1 && fields[0]!.startsWith('@'))) {
    throw new Error(`cron "${expression}" must have 5 fields, or 6 with seconds first`);
  }

  let first: Date | null;

  try {
    first = Bun.cron.parse(minutes, Date.now(), { tz });
  } catch (error) {
    throw new Error(`cron "${expression}": ${(error as Error).message}`, { cause: error });
  }

  if (first === null) throw new Error(`cron "${expression}" never fires`);

  return { expression, minutes, seconds, tz };
}

/** The first occurrence strictly after `after` (epoch ms), or undefined if none (8 years). */
export function nextCron(cron: CronExpression, after: number): number | undefined {
  const minute = Math.floor(after / 60_000) * 60_000;
  const tz = { tz: cron.tz };

  // Does the minute `after` falls in match? (parse() is strictly after its argument.)
  if (Bun.cron.parse(cron.minutes, minute - 1, tz)?.getTime() === minute) {
    const s = cron.seconds.find((sec) => minute + sec * 1000 > after);

    if (s !== undefined) return minute + s * 1000;
  }

  const next = Bun.cron.parse(cron.minutes, minute, tz);

  return next === null ? undefined : next.getTime() + cron.seconds[0]! * 1000;
}
