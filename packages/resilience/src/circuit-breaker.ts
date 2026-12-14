import { isThenable } from '@bunavel/core/internal';
import { CircuitOpenError } from './errors';
import type { CircuitBreaker } from './interfaces/circuit-breaker.interface';
import type {
  BreakerConfig,
  CircuitBreakerStats,
  CircuitBreakerStore,
} from './interfaces/circuit-breaker-store.interface';
import type { Hooks } from './interfaces/hooks.interface';
import type {
  BreakerAdmission,
  BreakerOutcome,
  BreakerTransition,
  CircuitState,
} from './resilience.types';

const TRANSITION_EVENT = {
  open: 'circuit-open',
  'half-open': 'circuit-half-open',
  closed: 'circuit-closed',
} as const;

export class BreakerImpl implements CircuitBreaker {
  private last: CircuitState = 'closed';

  constructor(
    readonly name: string,
    readonly config: Readonly<BreakerConfig>,
    private readonly store: CircuitBreakerStore,
    private readonly hooks: Hooks,
  ) {}

  get state(): CircuitState {
    return this.last;
  }

  private transition(t: BreakerTransition | undefined, source: string | undefined): void {
    if (!t) return;

    this.last = t.to;
    this.hooks.emit({
      type: TRANSITION_EVENT[t.to],
      policy: this.name,
      source,
      from: t.from,
      to: t.to,
    });
  }

  /** @internal Admit a call, or throw CircuitOpenError. */
  admit(
    source: string | undefined,
  ): (BreakerAdmission & { ok: true }) | Promise<BreakerAdmission & { ok: true }> {
    const out = this.store.acquire(this.name, this.config, this.hooks.now());

    // A store's thenable is resolved once here: the caller gets a native promise.
    return isThenable(out)
      ? Promise.resolve(out).then((a) => this.admitted(a, source))
      : this.admitted(out, source);
  }

  private admitted(
    a: BreakerAdmission,
    source: string | undefined,
  ): BreakerAdmission & { ok: true } {
    this.transition(a.transition, source);

    if (a.ok) {
      if (!a.transition) this.last = a.probe ? 'half-open' : 'closed';

      return a;
    }

    this.last = a.state;
    this.hooks.emit({
      type: 'circuit-rejected',
      policy: this.name,
      source,
      retryAfterMs: a.retryAfterMs,
    });
    throw new CircuitOpenError(this.name, a.retryAfterMs, a.state, source);
  }

  /** @internal */
  record(
    admission: { probe: boolean; generation: number },
    outcome: BreakerOutcome,
    source: string | undefined,
  ): void | Promise<void> {
    const out = this.store.record(this.name, this.config, outcome, admission, this.hooks.now());

    if (isThenable(out)) return Promise.resolve(out).then((t) => this.transition(t, source));

    this.transition(out, source);
  }

  async stats(): Promise<CircuitBreakerStats> {
    const s = await this.store.stats(this.name, this.config, this.hooks.now());

    this.last = s.state;

    return s;
  }

  async trip(): Promise<void> {
    this.transition(
      await this.store.force(this.name, this.config, 'open', this.hooks.now()),
      undefined,
    );
  }

  async reset(): Promise<void> {
    this.transition(
      await this.store.force(this.name, this.config, 'closed', this.hooks.now()),
      undefined,
    );
  }
}
