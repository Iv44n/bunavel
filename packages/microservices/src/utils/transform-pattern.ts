import { MAX_JSON_PATTERN_LENGTH } from '../microservices.constants';

// Limits on a pattern's route, the same as @nestjs/microservices v12 applies, so markers agree
// across the wire and a client can't make a route cost more than it sends.
const MAX_DEPTH = 5;
const MAX_KEYS = 20;
const MAX_KEY_LENGTH = 256;
const MAX_VALUE_LENGTH = 4096;
const MAX_TOTAL_KEYS = 100;

const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
// Any UTF-16 code unit outside ASCII, surrogates included.
const NON_ASCII = /[\u0080-￿]/;
// What is parsed as JSON before routing a string pattern, as @nestjs/microservices does.
const JSON_TEXT = /^\s*(?:[{["\-\d]|(?:true|false|null)\s*$)/;

type Inspection = { marker: string } | { keys: string[] };
type Inspections = WeakMap<object, { depth: number; inspection: Inspection }>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * ASCII keys in localeCompare order, then the rest in code unit order, the order
 * @nestjs/microservices sorts them in, so object patterns build the same route on both sides
 * (localeCompare can be slow on some other keys, and a client chooses the keys).
 */
function sortKeys(keys: string[]): string[] {
  const ascii: string[] = [];
  const other: string[] = [];

  for (const key of keys) (NON_ASCII.test(key) ? other : ascii).push(key);

  return [...ascii.sort((a, b) => a.localeCompare(b)), ...other.sort()];
}

/** One object of a pattern against the per-object limits: its keys, or its marker. */
function inspect(value: object, depth: number, seen: Inspections): Inspection {
  const cached = seen.get(value);

  if (cached?.depth === depth) return cached.inspection;

  let inspection: Inspection;

  if (depth > MAX_DEPTH) inspection = { marker: '[MAX_DEPTH_REACHED]' };
  // Object.keys() would make a string per item of a long array.
  else if (Array.isArray(value) && value.length > MAX_KEYS)
    inspection = { marker: '[TOO_MANY_KEYS]' };
  else {
    const keys = Object.keys(value);

    if (keys.length > MAX_KEYS) inspection = { marker: '[TOO_MANY_KEYS]' };
    else if (keys.some((key) => key.length > MAX_KEY_LENGTH))
      inspection = { marker: '[KEY_TOO_LONG]' };
    else inspection = { keys };
  }

  seen.set(value, { depth, inspection });

  return inspection;
}

/**
 * Walks the parts a route is built from until more than MAX_TOTAL_KEYS keys were counted
 * or, with `stopAtMarker`, until a part exceeds a limit. True if it stopped early.
 */
function walk(
  value: unknown,
  depth: number,
  left: { keys: number },
  stopAtMarker: boolean,
  seen: Inspections,
): boolean {
  if (typeof value === 'string')
    return stopAtMarker && depth > 0 && value.length > MAX_VALUE_LENGTH;

  if (!isObject(value)) return false;

  const inspection = inspect(value, depth, seen);

  if ('marker' in inspection) return stopAtMarker;

  left.keys -= inspection.keys.length;

  if (left.keys < 0) return true;

  return inspection.keys.some((key) => walk(value[key], depth + 1, left, stopAtMarker, seen));
}

/** Whether part of a pattern's route would be a marker (it exceeds a limit). */
export function exceedsPatternLimits(pattern: unknown): boolean {
  return walk(pattern, 0, { keys: MAX_TOTAL_KEYS }, true, new WeakMap());
}

function build(value: unknown, depth: number, seen: Inspections): string {
  if (typeof value === 'string' || typeof value === 'number') return `${value}`;

  if (!isObject(value)) return String(value);

  const inspection = inspect(value, depth, seen);

  if ('marker' in inspection) return inspection.marker;

  const parts = sortKeys(inspection.keys).map((key) => {
    const item = value[key];
    const head = `"${escape(key)}":`;

    if (typeof item !== 'string') return head + build(item, depth + 1, seen);

    // Unquoted, so no string value can produce the marker.
    return head + (item.length > MAX_VALUE_LENGTH ? '[VALUE_TOO_LONG]' : `"${escape(item)}"`);
  });

  return `{${parts.join(',')}}`;
}

/**
 * A pattern as the route string handlers are registered under, built as @nestjs/microservices
 * v12 builds it so routes match across the wire: strings and numbers as they are, objects with
 * their keys sorted (`{"cmd":"sum","v":1}`), so `{ v: 1, cmd: 'sum' }` and
 * `{ cmd: 'sum', v: 1 }` are one route. Past the limits (5 levels, 20 keys an object, 100 in
 * all, 256-character keys, 4096-character values) a part becomes a marker such as
 * `[TOO_MANY_KEYS]`, which no handler is registered under.
 */
export function patternToRoute(pattern: unknown): string {
  const seen: Inspections = new WeakMap();

  if (isObject(pattern) && walk(pattern, 0, { keys: MAX_TOTAL_KEYS }, false, seen))
    return '[TOO_MANY_KEYS]';

  return build(pattern, 0, seen);
}

/**
 * The route of a pattern received on the wire. Clients send object patterns as their route
 * string, which is parsed and rebuilt, so a route a client built differently still matches.
 */
export function routeFromWire(pattern: unknown): string {
  if (
    typeof pattern === 'string' &&
    pattern.length <= MAX_JSON_PATTERN_LENGTH &&
    JSON_TEXT.test(pattern)
  ) {
    try {
      return patternToRoute(JSON.parse(pattern));
    } catch {
      return pattern;
    }
  }

  return patternToRoute(pattern);
}
