/**
 * Retries after an unknown outcome stop this long before the provider forgets the
 * idempotency key: a tenth of its window, at most an hour.
 */
export function windowMargin(window: number): number {
  return Math.min(60 * 60 * 1000, window / 10);
}
