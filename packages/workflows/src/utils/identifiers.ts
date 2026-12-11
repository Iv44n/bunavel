import { MAX_ID_LENGTH } from '../workflows.constants';

/** A non-empty string of at most `max` characters, or a TypeError/RangeError naming `what`. */
export function checkId(value: unknown, what: string, max = MAX_ID_LENGTH): string {
  if (typeof value !== 'string' || value === '')
    throw new TypeError(`${what} must be a non-empty string, got ${String(value)}`);

  if (value.length > max)
    throw new RangeError(`${what} must be at most ${max} characters, got ${value.length}`);

  return value;
}

/** An optional key: undefined/null stays null; otherwise checked like an id. */
export function checkKey(value: unknown, what: string): string | null {
  if (value === undefined || value === null) return null;

  return checkId(value, what);
}
