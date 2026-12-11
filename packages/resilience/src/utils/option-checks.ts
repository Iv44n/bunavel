const isInt = (v: unknown, min: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min;

export function intOption(value: unknown, fallback: number, min: number, what: string): number {
  const v = value ?? fallback;

  if (!isInt(v, min))
    throw new RangeError(`${what} must be an integer >= ${min}, got ${String(v)}`);

  return v;
}

export function fnOption<F>(value: unknown, what: string): F | undefined {
  if (value === undefined) return undefined;

  if (typeof value !== 'function') throw new TypeError(`${what} must be a function`);

  return value as F;
}

export function checkObject(value: unknown, what: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError(`${what} must be an object or false`);
}
