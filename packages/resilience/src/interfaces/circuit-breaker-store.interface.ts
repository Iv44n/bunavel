import type {
  Awaitable,
  BreakerAdmission,
  BreakerOutcome,
  BreakerTransition,
  CircuitState,
} from '../resilience.types';

/** A breaker's settings, normalized (durations in ms). */
export interface BreakerConfig {
  /** Percentage of failed calls (0-100] in the window that opens the breaker. */
  failureRateThreshold: number;
  /** Calls the window must hold before the rate is evaluated. */
  minimumCalls: number;
  window: { type: 'count'; size: number } | { type: 'time'; sizeMs: number };
  openDurationMs: number;
  halfOpenMaxCalls: number;
}

export interface CircuitBreakerStats {
  name: string;
  state: CircuitState;
  /** Calls recorded in the current window (closed state). */
  calls: number;
  failures: number;
  /** failures / calls, in percent (0 when the window is empty). */
  failureRate: number;
  /** When the breaker last opened (ms since the epoch), if it is open or half-open. */
  openedAt: number | undefined;
  /** ms until an open breaker lets a probe through; 0 otherwise. */
  retryAfterMs: number;
  /** Probes running while half-open. */
  halfOpenCalls: number;
}

/**
 * Where breaker state lives. The default `MemoryCircuitBreakerStore` keeps it in this process,
 * as Nest does. Every method may return a promise, so a shared store (Redis, with each method
 * one Lua script) can be added later without changing callers: the decorators and policies
 * already await it. A store owns the state machine, so that the decision and the update are
 * atomic wherever the state lives.
 */
export interface CircuitBreakerStore {
  acquire(name: string, config: BreakerConfig, now: number): Awaitable<BreakerAdmission>;
  record(
    name: string,
    config: BreakerConfig,
    outcome: BreakerOutcome,
    admission: { probe: boolean; generation: number },
    now: number,
  ): Awaitable<BreakerTransition | undefined>;
  stats(name: string, config: BreakerConfig, now: number): Awaitable<CircuitBreakerStats>;
  /** Force a state (`trip()` / `reset()`): `'open'` starts a new open period. */
  force(
    name: string,
    config: BreakerConfig,
    state: 'open' | 'closed',
    now: number,
  ): Awaitable<BreakerTransition | undefined>;
}
