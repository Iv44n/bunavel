/**
 * Milliseconds to wait from a `Retry-After` header (delta-seconds or an HTTP date), or
 * undefined when absent or unparsable.
 */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null) return undefined;

  const trimmed = value.trim();

  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);

  const at = Date.parse(trimmed);

  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
