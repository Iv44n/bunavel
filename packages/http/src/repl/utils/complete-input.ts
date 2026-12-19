import { REPL_COMMANDS } from '../repl.constants';

/** The dotted name being typed at the end of the line: `users.fi`, `get`, `app.`. */
const TRAILING_PATH = /(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$]?[\w$]*$/;

/** Every string key reachable on `value`, its prototype chain included. */
function keysOf(value: unknown): string[] {
  const keys = new Set<string>();
  let o: unknown = value;

  if (typeof o !== 'object' && typeof o !== 'function') o = Object(o);

  for (; o !== null && o !== undefined; o = Object.getPrototypeOf(o))
    for (const key of Object.getOwnPropertyNames(o)) keys.add(key);

  return [...keys];
}

/** Follows `a.b.c` from the global scope without calling anything but getters. */
function lookup(path: string[]): unknown {
  let value: unknown = globalThis;

  for (const key of path) {
    if (value === null || value === undefined) return undefined;

    value = (value as Record<string, unknown>)[key];
  }

  return value;
}

/**
 * Tab completion: dot commands at the start of a line, else the globals (the helpers and what
 * the session declared) or the properties of the dotted name before the cursor. Returns the
 * candidates and the text they replace, as node:readline's completer expects.
 */
export function completeInput(line: string): [string[], string] {
  if (/^\s*\.\w*$/.test(line)) {
    const typed = line.trim();

    return [REPL_COMMANDS.filter((c) => c.startsWith(typed)), typed];
  }

  const match = TRAILING_PATH.exec(line);
  const typed = match?.[0] ?? '';

  // A property of something that isn't a plain name (`get(X).he`, `list[0].na`, `a?.b`):
  // finding the object would mean running code, so nothing is offered.
  if (match && line[match.index - 1] === '.') return [[], typed];

  const parts = typed.split('.');
  const partial = parts.pop() ?? '';
  const prefix = parts.length > 0 ? `${parts.join('.')}.` : '';
  let keys: string[];

  try {
    keys = keysOf(parts.length > 0 ? lookup(parts) : globalThis);
  } catch {
    return [[], typed];
  }

  const hits = keys
    .filter((k) => k.startsWith(partial) && /^[A-Za-z_$][\w$]*$/.test(k))
    .sort()
    .map((k) => prefix + k);

  return [hits, typed];
}
