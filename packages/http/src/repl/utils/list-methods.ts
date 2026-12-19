/**
 * The methods callable on `target`: an instance (its own function fields, then its prototype
 * chain) or a class (what its instances get). Getters aren't run; `constructor` and symbol keys
 * are left out, and a method overridden in a subclass is listed once.
 */
export function listMethods(target: unknown): string[] {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function'))
    throw new TypeError(`methods(): pass an instance or a class (got ${String(target)})`);

  const isClassLike =
    typeof target === 'function' &&
    typeof (target as { prototype?: unknown }).prototype === 'object';
  const start: object = isClassLike ? (target as { prototype: object }).prototype : target;
  const names = new Set<string>();

  for (let o: object | null = start; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    if (o === Function.prototype) break;

    for (const key of Object.getOwnPropertyNames(o)) {
      if (key === 'constructor' || names.has(key)) continue;

      const value = Object.getOwnPropertyDescriptor(o, key)?.value;

      if (typeof value === 'function') names.add(key);
    }
  }

  return [...names];
}
