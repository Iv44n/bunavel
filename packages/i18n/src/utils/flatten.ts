/**
 * Nested catalog objects as `a.b.c` keys; arrays by index, numbers and booleans as text.
 * `onCollision` hears of a key defined twice (`{ 'a.b': 'x', a: { b: 'y' } }`).
 */
export function flatten(tree: unknown, onCollision?: (key: string) => void): Map<string, string> {
  const into = new Map<string, string>();

  walk(tree, '', into, onCollision, []);

  return into;
}

function walk(
  tree: unknown,
  prefix: string,
  into: Map<string, string>,
  onCollision: ((key: string) => void) | undefined,
  ancestors: object[],
): void {
  if (tree === null || tree === undefined) return;

  if (typeof tree !== 'object') {
    if (into.has(prefix)) onCollision?.(prefix);

    into.set(prefix, String(tree));

    return;
  }

  // YAML aliases can make a catalog cyclic.
  if (ancestors.includes(tree)) throw new Error(`"${prefix}" refers to itself (a cyclic alias)`);

  ancestors.push(tree);

  for (const [key, value] of Object.entries(tree))
    walk(value, prefix ? `${prefix}.${key}` : key, into, onCollision, ancestors);

  ancestors.pop();
}

/** Throws when `tree` contains itself (a cyclic YAML alias). */
export function assertAcyclic(tree: unknown, ancestors: object[] = []): void {
  if (typeof tree !== 'object' || tree === null) return;

  if (ancestors.includes(tree)) throw new Error('it contains a cyclic alias');

  ancestors.push(tree);

  for (const value of Object.values(tree)) assertAcyclic(value, ancestors);

  ancestors.pop();
}

/** Path segments that would reach Object.prototype through an ordinary object. */
export const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Merges `source` into `target` in place, deeply; `source` wins on conflicts. New objects have no prototype. */
export function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(source)) {
    if (UNSAFE_KEYS.has(key)) continue;

    const current = Object.hasOwn(target, key) ? target[key] : undefined;

    if (isPlainObject(current) && isPlainObject(value)) deepMerge(current, value);
    else if (isPlainObject(value)) {
      const copy: Record<string, unknown> = Object.create(null);

      deepMerge(copy, value);
      target[key] = copy;
    } else target[key] = value;
  }
}
