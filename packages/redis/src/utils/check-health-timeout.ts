export function checkHealthTimeout(ms: unknown): void {
  if (typeof ms !== 'number' || Number.isNaN(ms) || ms < 0) {
    throw new Error(
      `RedisModule: healthTimeout must be a number of ms >= 0 (0 or Infinity disables it), got ${String(ms)}`,
    );
  }
}
