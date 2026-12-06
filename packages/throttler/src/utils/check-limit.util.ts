/** @internal */
export function checkLimit(limit: unknown, where: string): void {
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
    throw new RangeError(`${where}: limit must be an integer >= 0, got ${String(limit)}`);
  }
}
