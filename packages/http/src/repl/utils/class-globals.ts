import type { ModuleRef } from '@bunavel/core/internal';
import { isInternalToken } from './is-internal-token';

/**
 * The app's modules, provider classes and controllers by class name, so `get(UsersService)`
 * works without an import. A name the global scope already has (`Request`, `Cache`) is left
 * out, and so is one that two different classes share: import those. The framework's own
 * classes (isInternalToken()) aren't added.
 */
export function classGlobals(modules: readonly ModuleRef[]): Record<string, Function> {
  const found = new Map<string, Function | null>();

  const add = (value: unknown) => {
    if (typeof value !== 'function' || !/^[A-Za-z_$][\w$]*$/.test(value.name)) return;

    const seen = found.get(value.name);

    if (seen === undefined) found.set(value.name, value);
    else if (seen !== value) found.set(value.name, null);
  };

  for (const m of modules) {
    if (isInternalToken(m.type, m)) continue;

    add(m.type);

    for (const token of m.records.keys()) if (!isInternalToken(token, m)) add(token);

    for (const controller of m.controllers) add(controller);
  }

  const out: Record<string, Function> = {};

  for (const [name, value] of found) if (value && !(name in globalThis)) out[name] = value;

  return out;
}
