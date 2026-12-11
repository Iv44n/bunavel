import type { ModuleRef } from '@bunavel/core';

type Records = ModuleRef['records'];
export type ProviderRecord = Records extends Map<unknown, infer R> ? R : never;

/** The class a provider record builds, if it can be known (aliases are skipped). */
export function classOf(record: ProviderRecord): Function | undefined {
  const p = record.provider;

  if (typeof p === 'function') return p;

  if ('useClass' in p) return p.useClass;

  if ('useExisting' in p) return undefined;

  if (record.state !== 'done') return undefined;

  const instance = record.instance;

  if (typeof instance !== 'object' || instance === null) return undefined;

  const ctor: unknown = Object.getPrototypeOf(instance)?.constructor;

  return typeof ctor === 'function' && ctor !== Object ? ctor : undefined;
}
