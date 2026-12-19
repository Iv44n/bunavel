/**
 * One attempt's signal: the caller's (and the call's) combined with the attempt's own
 * `AbortSignal.timeout()`. `AbortSignal.any()` is the web standard; Bun's docs list
 * AbortSignal as a web global without detailing it, so the tests cover the combination.
 */
export function attemptSignal(
  outer: AbortSignal | undefined,
  timeoutMs: number | undefined,
): { signal: AbortSignal; timeout: AbortSignal | undefined } {
  const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);

  if (outer && timeout) return { signal: AbortSignal.any([outer, timeout]), timeout };

  return { signal: outer ?? timeout ?? new AbortController().signal, timeout };
}
