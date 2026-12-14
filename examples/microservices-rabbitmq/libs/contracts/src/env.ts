/** A positive integer from the environment, or `fallback` when unset; anything else throws. */
export function positiveInt(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;

  const n = Number(value);

  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);

  return n;
}
