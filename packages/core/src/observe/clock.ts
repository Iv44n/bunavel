// Bun.nanoseconds() counts from process start on a monotonic clock; wall time is that plus
// an offset to the Unix epoch. The offset is re-taken from Date.now() at most once a second,
// so a step of the system clock (NTP, a manual change) shows within a second instead of
// never. Durations stay on the monotonic clock.
const REANCHOR_NS = 1e9;
let origin = Date.now() - Bun.nanoseconds() / 1e6;
let anchoredAt = Bun.nanoseconds();

/** @internal Epoch milliseconds at Bun.nanoseconds() 0, re-anchored to the wall clock each second. */
export function originMs(): number {
  const now = Bun.nanoseconds();

  if (now - anchoredAt > REANCHOR_NS) {
    origin = Date.now() - now / 1e6;
    anchoredAt = now;
  }

  return origin;
}

/** A Bun.nanoseconds() value as whole epoch milliseconds: no Date per line. */
export function epochMs(ns: number): number {
  return Math.floor(originMs() + ns / 1e6);
}
