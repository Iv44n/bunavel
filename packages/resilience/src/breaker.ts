export type CircuitState = 'closed' | 'open' | 'half-open';

export type Awaitable<T> = T | Promise<T>;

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

export type BreakerTransition = { from: CircuitState; to: CircuitState };

/** The answer to "may this call go through?". */
export type BreakerAdmission =
  | {
      ok: true;
      /** A half-open probe: its outcome decides whether the breaker closes. */
      probe: boolean;
      /** Opaque to the caller: hand it back to record(). */
      generation: number;
      transition?: BreakerTransition;
    }
  | {
      ok: false;
      state: 'open' | 'half-open';
      retryAfterMs: number;
      transition?: BreakerTransition;
    };

export type BreakerOutcome = 'success' | 'failure' | 'ignored';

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

const BUCKETS = 10;

/** Outcomes of the last N calls, in a ring. */
class CountWindow {
  private readonly ring: Uint8Array; // 0 empty, 1 success, 2 failure
  private head = 0;
  calls = 0;
  failures = 0;

  constructor(size: number) {
    this.ring = new Uint8Array(size);
  }

  add(failed: boolean, _now: number): void {
    const old = this.ring[this.head]!;
    if (old !== 0) {
      this.calls--;
      if (old === 2) this.failures--;
    }
    this.ring[this.head] = failed ? 2 : 1;
    this.head = (this.head + 1) % this.ring.length;
    this.calls++;
    if (failed) this.failures++;
  }

  totals(_now: number): { calls: number; failures: number } {
    return { calls: this.calls, failures: this.failures };
  }

  clear(): void {
    this.ring.fill(0);
    this.head = 0;
    this.calls = this.failures = 0;
  }
}

/**
 * Outcomes of the last `sizeMs`, in 10 buckets of sizeMs/10 each: the window slides one bucket
 * at a time, so a call is forgotten between 90% and 100% of `sizeMs` after it was recorded.
 */
class TimeWindow {
  private readonly epochs = new Float64Array(BUCKETS).fill(-1);
  private readonly calls = new Uint32Array(BUCKETS);
  private readonly failures = new Uint32Array(BUCKETS);
  private readonly bucketMs: number;

  constructor(sizeMs: number) {
    this.bucketMs = Math.max(1, sizeMs / BUCKETS);
  }

  add(failed: boolean, now: number): void {
    const epoch = Math.floor(now / this.bucketMs);
    const i = epoch % BUCKETS;
    if (this.epochs[i] !== epoch) {
      this.epochs[i] = epoch;
      this.calls[i] = 0;
      this.failures[i] = 0;
    }
    this.calls[i]!++;
    if (failed) this.failures[i]!++;
  }

  totals(now: number): { calls: number; failures: number } {
    const epoch = Math.floor(now / this.bucketMs);
    let calls = 0;
    let failures = 0;
    for (let i = 0; i < BUCKETS; i++) {
      const e = this.epochs[i]!;
      if (e > epoch - BUCKETS && e <= epoch) {
        calls += this.calls[i]!;
        failures += this.failures[i]!;
      }
    }
    return { calls, failures };
  }

  clear(): void {
    this.epochs.fill(-1);
  }
}

type Entry = {
  state: CircuitState;
  generation: number;
  openedAt: number | undefined;
  halfOpenCalls: number;
  halfOpenSuccesses: number;
  window: CountWindow | TimeWindow;
};

/**
 * In-process breaker state: synchronous, no timers (an open breaker turns half-open on the
 * first call after `openDuration`). Each process keeps its own, as in Nest.
 */
export class MemoryCircuitBreakerStore implements CircuitBreakerStore {
  private readonly entries = new Map<string, Entry>();

  private entry(name: string, config: BreakerConfig): Entry {
    let e = this.entries.get(name);
    if (!e) {
      e = {
        state: 'closed',
        generation: 0,
        openedAt: undefined,
        halfOpenCalls: 0,
        halfOpenSuccesses: 0,
        window:
          config.window.type === 'count'
            ? new CountWindow(config.window.size)
            : new TimeWindow(config.window.sizeMs),
      };
      this.entries.set(name, e);
    }
    return e;
  }

  private move(e: Entry, to: CircuitState, now: number): BreakerTransition {
    const from = e.state;
    e.state = to;
    e.generation++;
    e.halfOpenCalls = 0;
    e.halfOpenSuccesses = 0;
    if (to === 'open') e.openedAt = now;
    if (to === 'closed') {
      e.openedAt = undefined;
      e.window.clear();
    }
    return { from, to };
  }

  acquire(name: string, config: BreakerConfig, now: number): BreakerAdmission {
    const e = this.entry(name, config);
    if (e.state === 'closed') return { ok: true, probe: false, generation: e.generation };
    let transition: BreakerTransition | undefined;
    if (e.state === 'open') {
      const until = e.openedAt! + config.openDurationMs;
      if (now < until) return { ok: false, state: 'open', retryAfterMs: until - now };
      // openedAt stays: stats show when the current outage began.
      transition = this.move(e, 'half-open', now);
    }
    if (e.halfOpenCalls < config.halfOpenMaxCalls) {
      e.halfOpenCalls++;
      return { ok: true, probe: true, generation: e.generation, transition };
    }
    return { ok: false, state: 'half-open', retryAfterMs: 0, transition };
  }

  record(
    name: string,
    config: BreakerConfig,
    outcome: BreakerOutcome,
    admission: { probe: boolean; generation: number },
    now: number,
  ): BreakerTransition | undefined {
    const e = this.entry(name, config);
    // The breaker changed state since this call was admitted (it opened, or trip()/reset()):
    // its outcome belongs to a period that is over.
    if (admission.generation !== e.generation) return undefined;
    if (e.state === 'half-open') {
      if (!admission.probe) return undefined;
      e.halfOpenCalls--;
      if (outcome === 'failure') return this.move(e, 'open', now);
      if (outcome === 'success' && ++e.halfOpenSuccesses >= config.halfOpenMaxCalls)
        return this.move(e, 'closed', now);
      return undefined;
    }
    if (e.state !== 'closed' || outcome === 'ignored') return undefined;
    e.window.add(outcome === 'failure', now);
    if (outcome === 'failure') {
      const { calls, failures } = e.window.totals(now);
      if (calls >= config.minimumCalls && (failures / calls) * 100 >= config.failureRateThreshold)
        return this.move(e, 'open', now);
    }
    return undefined;
  }

  stats(name: string, config: BreakerConfig, now: number): CircuitBreakerStats {
    const e = this.entry(name, config);
    const { calls, failures } =
      e.state === 'closed' ? e.window.totals(now) : { calls: 0, failures: 0 };
    return {
      name,
      state: e.state,
      calls,
      failures,
      failureRate: calls === 0 ? 0 : (failures / calls) * 100,
      openedAt: e.openedAt,
      retryAfterMs: e.state === 'open' ? Math.max(0, e.openedAt! + config.openDurationMs - now) : 0,
      halfOpenCalls: e.halfOpenCalls,
    };
  }

  force(
    name: string,
    config: BreakerConfig,
    state: 'open' | 'closed',
    now: number,
  ): BreakerTransition | undefined {
    const e = this.entry(name, config);
    if (e.state === state && state === 'closed') {
      e.window.clear();
      return undefined;
    }
    return this.move(e, state, now);
  }
}
