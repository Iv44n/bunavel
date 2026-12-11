import type { ModuleRef } from '@bunavel/core';

// Per app (its container): the client names registered so far.
const claimed = new WeakMap<object, Set<string>>();

/**
 * Fails boot when two `PrismaModule.forRoot()`/`forRootAsync()` calls in one app use the same
 * name, instead of one silently replacing the other. Importing the same `forRoot()` result
 * twice is one registration, not two.
 */
export function claimName(ref: ModuleRef | null, name: string): void {
  if (!ref) return;

  let names = claimed.get(ref.container);

  if (!names) claimed.set(ref.container, (names = new Set()));

  if (names.has(name))
    throw new Error(
      `PrismaModule: the client name "${name}" is registered twice; give each client its own name`,
    );

  names.add(name);
}
