export function checkKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key === '')
    throw new TypeError(`Locks: key must be a non-empty string, got ${String(key)}`);
}
