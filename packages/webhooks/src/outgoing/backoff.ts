import type { ResolvedWebhooksOptions } from '../interfaces/resolved-options.interface';

/**
 * The delay after failed attempt `attempt` (1 for the first): `delay * factor^(attempt-1)`
 * capped at `maxDelay`, minus up to 20% jitter so a batch that failed together spreads out.
 * A `Retry-After` longer than that is waited out instead (still capped at `maxDelay`).
 */
export function retryDelay(
  retry: ResolvedWebhooksOptions['retry'],
  attempt: number,
  retryAfterMs: number | undefined,
  random: () => number = Math.random,
): number {
  const base = Math.min(retry.maxDelay, retry.delay * retry.factor ** Math.max(0, attempt - 1));
  const jittered = base * (0.8 + 0.2 * random());
  const wanted = retryAfterMs === undefined ? jittered : Math.max(jittered, retryAfterMs);

  return Math.round(Math.min(retry.maxDelay, wanted));
}

/** The whole schedule without jitter: how long a delivery is retried before it fails. */
export function retrySpan(retry: ResolvedWebhooksOptions['retry']): number {
  let total = 0;

  for (let a = 1; a < retry.attempts; a++)
    total += Math.min(retry.maxDelay, retry.delay * retry.factor ** (a - 1));

  return total;
}

/** The longest an endpoint pauses without a `Retry-After`. */
export const MAX_PAUSE_MS = 60_000;

/**
 * How long a 429/502/503/504 pauses the endpoint: its `Retry-After` (capped at `maxDelay`),
 * else 5s doubling per attempt of the delivery that got it, capped at a minute.
 */
export function pauseFor(
  retry: ResolvedWebhooksOptions['retry'],
  attempt: number,
  retryAfterMs: number | undefined,
): number {
  if (retryAfterMs !== undefined) return Math.min(retry.maxDelay, retryAfterMs);

  return Math.min(MAX_PAUSE_MS, 5_000 * 2 ** Math.max(0, attempt - 1));
}

/** Statuses that say "slow down": the endpoint's other deliveries wait too. */
export const PAUSE_STATUSES = new Set([429, 502, 503, 504]);
