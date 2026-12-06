import type { ModuleRef } from '@bunavel/core';

// Per app (its container): the database names registered so far.
const claimed = new WeakMap<object, Set<string>>();

/**
 * Fails boot when two `DrizzleModule.forRoot()`/`forRootAsync()` calls in one app use the same
 * name (as Nest does), instead of one silently replacing the other. Importing the same
 * `forRoot()` result twice is one registration, not two.
 */
export function claimName(ref: ModuleRef | null, name: string): true {
  if (!ref) return true;
  let names = claimed.get(ref.container);
  if (!names) claimed.set(ref.container, (names = new Set()));
  if (names.has(name))
    throw new Error(
      `DrizzleModule: the database name "${name}" is registered twice; give each database its own name`,
    );
  names.add(name);
  return true;
}
