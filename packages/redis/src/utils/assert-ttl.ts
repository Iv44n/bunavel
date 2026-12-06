/** Throws unless `ttl` is a finite number >= 0 (0 = no expiry). */
export function assertTtl(ttl: number, where: string): void {
  if (!Number.isFinite(ttl) || ttl < 0) {
    throw new RangeError(
      `${where}: TTL must be a finite number of seconds >= 0 (0 = no expiry), got ${ttl}`,
    );
  }
}
