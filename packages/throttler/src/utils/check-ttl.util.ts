/** @internal */
export function checkTtl(ttl: unknown, where: string): void {
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) {
    throw new RangeError(`${where}: ttl must be a positive number of ms, got ${String(ttl)}`);
  }
}
