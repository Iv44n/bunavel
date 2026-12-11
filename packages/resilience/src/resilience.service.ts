import { inject, ModuleRef } from '@bunavel/core';
import { currentModuleRef } from '@bunavel/core/internal';
import { ErrorMappers } from '@bunavel/http';
import { MemoryCircuitBreakerStore } from './breaker';
import { BreakerImpl } from './circuit-breaker';
import { resilienceErrors } from './errors';
import type { Bulkhead } from './interfaces/bulkhead.interface';
import type { BulkheadOptions } from './interfaces/bulkhead-options.interface';
import type { CircuitBreaker } from './interfaces/circuit-breaker.interface';
import type { CircuitBreakerOptions } from './interfaces/circuit-breaker-options.interface';
import type {
  BreakerConfig,
  CircuitBreakerStore,
} from './interfaces/circuit-breaker-store.interface';
import type { Hooks } from './interfaces/hooks.interface';
import type { OutboundRateLimiter } from './interfaces/outbound-rate-limiter.interface';
import type { PolicyOptions } from './interfaces/policy-options.interface';
import type { RateLimitOptions } from './interfaces/rate-limit-options.interface';
import type { ResilienceModuleOptions } from './interfaces/resilience-module-options.interface';
import type { ResolvedResilienceOptions } from './interfaces/resolved-resilience-options.interface';
import type { Stages } from './interfaces/stages.interface';
import { BulkheadState, RateLimiterState } from './limits';
import { Policy } from './policy';
import { RESILIENCE_OPTIONS } from './resilience.constants';
import type { Emitter, Listener, ResilienceEvent, StageNames } from './resilience.types';
import { allNamed } from './utils/all-named';
import { checkPolicyOptions } from './utils/check-policy-options';
import { resolveBreaker } from './utils/resolve-breaker';
import { resolveBulkhead } from './utils/resolve-bulkhead';
import { resolveModuleOptions } from './utils/resolve-module-options';
import { resolveRateLimit } from './utils/resolve-rate-limit';
import { resolveRetry } from './utils/resolve-retry';
import { resolveTimeout } from './utils/resolve-timeout';
import { sameConfig } from './utils/same-config';

/**
 * Programmatic policies and the state behind every decorator: breakers, bulkheads and rate
 * limiters by name, and the event stream. `inject(ResilienceService)` anywhere.
 */
export class ResilienceService {
  readonly options: ResolvedResilienceOptions;
  private readonly breakers = new Map<string, BreakerImpl>();
  private readonly bulkheadMap = new Map<string, BulkheadState>();
  private readonly limiters = new Map<string, RateLimiterState>();
  private readonly presetPolicies = new Map<string, Policy>();
  private readonly listeners = new Set<Listener>();
  private emitter: Emitter | undefined;
  /** @internal */
  readonly hooks: Hooks = {
    emit: (event) => this.emit(event),
    now: () => Date.now(),
  };
  private readonly moduleRef: ModuleRef | undefined;
  private readonly store: CircuitBreakerStore;

  /** Inside DI the options come from ResilienceModule; `new ResilienceService(opts)` works outside it. */
  constructor(options?: ResilienceModuleOptions) {
    let injected: ResolvedResilienceOptions | undefined;
    let ref: ModuleRef | undefined;

    // Outside an injection context (`new ResilienceService()`): standalone defaults.
    if (options === undefined && currentModuleRef()) {
      injected = inject(RESILIENCE_OPTIONS, { optional: true });
      ref = inject(ModuleRef);
    }

    this.options = injected ?? resolveModuleOptions(options);
    this.moduleRef = ref;
    this.store = this.options.store ?? new MemoryCircuitBreakerStore();

    if (ref && this.options.mapErrors) inject(ErrorMappers).add(resilienceErrors());
  }

  /** @internal Connects the optional EventEmitter (lazily imported). */
  async connectEvents(): Promise<void> {
    if (!this.options.events || !this.moduleRef || this.emitter) return;

    let mod: { EventEmitter?: unknown };

    try {
      mod = (await import('@bunavel/events')) as { EventEmitter?: unknown };
    } catch {
      return; // not installed
    }

    const token = mod.EventEmitter as (abstract new (...args: never[]) => Emitter) | undefined;

    if (token) this.emitter = this.moduleRef.get(token, { optional: true });
  }

  /** Subscribe to every event; returns the unsubscribe function. */
  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  private emit(event: ResilienceEvent): void {
    const log = this.options.logger;

    if (log) {
      try {
        const who = event.source ? ` (${event.source})` : '';

        if (event.type === 'circuit-open')
          log.warn(`circuit breaker "${event.policy}" opened${who}`);
        else if (event.type === 'circuit-half-open')
          log.log(`circuit breaker "${event.policy}" half-open: letting a probe through${who}`);
        else if (event.type === 'circuit-closed')
          log.log(`circuit breaker "${event.policy}" closed${who}`);
      } catch {
        // A broken logger must not break the call.
      }
    }

    for (const l of this.listeners) {
      try {
        l(event);
      } catch (error) {
        console.error('[bunavel:resilience] onEvent listener failed', error);
      }
    }

    // EventEmitter.emit never throws (it logs failing listeners).
    this.emitter?.emit(`resilience.${event.type}`, event);
  }

  /** The policy for a preset; its breaker, bulkhead and rate limiter are shared under its name. */
  preset(name: string): Policy {
    let policy = this.presetPolicies.get(name);

    if (!policy) {
      const options = this.options.presets[name];

      if (!options) throw new Error(this.unknownPreset(name));

      policy = new Policy(name, this.stagesFor(options, name, allNamed(name)), this.hooks);
      this.presetPolicies.set(name, policy);
    }

    return policy;
  }

  /** @internal */
  unknownPreset(name: string): string {
    const known = Object.keys(this.options.presets);

    return `Unknown resilience preset '${name}' (${known.length ? `known: ${known.join(', ')}` : 'no presets are configured'})`;
  }

  /**
   * A policy from stages. `name` names its breaker, bulkhead and rate limiter when they don't
   * name themselves, so two `create()` calls with one name share them. Defaults: `'policy'`.
   */
  create(options: PolicyOptions, name = 'policy'): Policy {
    checkPolicyOptions(options, this.options.defaults, `create('${name}')`);

    return new Policy(name, this.stagesFor(options, name, allNamed(name)), this.hooks);
  }

  /** @internal Stages from fully decided stage options; `names` are the stateful stages' default names. */
  stagesFor(options: PolicyOptions, label: string, names: StageNames): Stages {
    const d = this.options.defaults;
    const breaker = options.circuitBreaker
      ? resolveBreaker(options.circuitBreaker, d.circuitBreaker, names.circuitBreaker)
      : undefined;

    return {
      label,
      retry: options.retry ? resolveRetry(options.retry, d.retry) : undefined,
      timeoutMs:
        options.timeout === undefined || options.timeout === false
          ? undefined
          : resolveTimeout(options.timeout),
      breaker: breaker ? this.breakerFor(breaker.name, breaker.config) : undefined,
      recordIf: breaker?.recordIf,
      bulkhead: options.bulkhead
        ? this.bulkheadFor(resolveBulkhead(options.bulkhead, d.bulkhead, names.bulkhead))
        : undefined,
      rateLimiter: options.outboundRateLimit
        ? this.limiterFor(
            resolveRateLimit(
              options.outboundRateLimit,
              d.outboundRateLimit,
              names.outboundRateLimit,
            ),
          )
        : undefined,
    };
  }

  private breakerFor(name: string, config: BreakerConfig): BreakerImpl {
    const existing = this.breakers.get(name);

    if (existing) {
      if (!sameConfig(existing.config, config))
        throw new Error(
          `Circuit breaker "${name}" is already defined with other settings ` +
            `(${JSON.stringify(existing.config)}); give one of them another name`,
        );

      return existing;
    }

    const breaker = new BreakerImpl(name, config, this.store, this.hooks);

    this.breakers.set(name, breaker);

    return breaker;
  }

  private bulkheadFor(r: ReturnType<typeof resolveBulkhead>): BulkheadState {
    const existing = this.bulkheadMap.get(r.name);

    if (existing) {
      if (!sameConfig(existing.config, r.config))
        throw new Error(
          `Bulkhead "${r.name}" is already defined with other settings; give one of them another name`,
        );

      return existing;
    }

    const b = new BulkheadState(r.name, r.config, (e) =>
      this.emit({
        type: 'bulkhead-rejected',
        policy: e.policy,
        source: e.source,
        reason: e.reason,
        active: e.active,
        queued: e.queued,
      }),
    );

    this.bulkheadMap.set(r.name, b);

    return b;
  }

  private limiterFor(r: ReturnType<typeof resolveRateLimit>): RateLimiterState {
    const existing = this.limiters.get(r.name);

    if (existing) {
      if (!sameConfig(existing.config, r.config))
        throw new Error(
          `Outbound rate limit "${r.name}" is already defined with other settings; give one of them another name`,
        );

      return existing;
    }

    const l = new RateLimiterState(r.name, r.config, this.hooks.now, (e) =>
      this.emit({
        type: 'rate-limited',
        policy: e.policy,
        source: e.source,
        retryAfterMs: e.retryAfterMs,
      }),
    );

    this.limiters.set(r.name, l);

    return l;
  }

  /**
   * The breaker with this name. Without options it must exist already (from a preset, a
   * decorator that ran, or create()); with options it's created when missing.
   */
  circuitBreaker(
    name: string,
    options?: Omit<CircuitBreakerOptions, 'name' | 'recordIf'>,
  ): CircuitBreaker {
    const existing = this.breakers.get(name);

    if (existing && !options) return existing;

    if (!options) {
      // A preset's breaker exists once the preset is first used: build it now.
      const preset = this.options.presets[name];

      if (preset?.circuitBreaker) {
        const b = this.preset(name).stages.breaker;

        if (b && b.name === name) return b;
      }

      throw new Error(`Unknown circuit breaker "${name}"`);
    }

    const r = resolveBreaker(options, this.options.defaults.circuitBreaker, name);

    return this.breakerFor(name, r.config);
  }

  /** The bulkhead with this name; see circuitBreaker() for when it's created. */
  bulkhead(name: string, options?: Omit<BulkheadOptions, 'name'>): Bulkhead {
    const existing = this.bulkheadMap.get(name);

    if (existing && !options) return existing;

    if (!options) {
      const preset = this.options.presets[name];

      if (preset?.bulkhead) {
        const b = this.preset(name).stages.bulkhead;

        if (b && b.name === name) return b;
      }

      throw new Error(`Unknown bulkhead "${name}"`);
    }

    return this.bulkheadFor(resolveBulkhead(options, this.options.defaults.bulkhead, name));
  }

  /** The outbound rate limiter with this name (created by a preset or create()). */
  rateLimiter(name: string, options?: Omit<RateLimitOptions, 'name'>): OutboundRateLimiter {
    const existing = this.limiters.get(name);

    if (existing && !options) return existing;

    if (!options) {
      const preset = this.options.presets[name];

      if (preset?.outboundRateLimit) {
        const l = this.preset(name).stages.rateLimiter;

        if (l && l.name === name) return l;
      }

      throw new Error(`Unknown outbound rate limit "${name}"`);
    }

    return this.limiterFor(
      resolveRateLimit({ ...options }, this.options.defaults.outboundRateLimit, name),
    );
  }

  /** Every breaker created so far, e.g. for a health endpoint. */
  circuitBreakers(): CircuitBreaker[] {
    return [...this.breakers.values()];
  }

  bulkheads(): Bulkhead[] {
    return [...this.bulkheadMap.values()];
  }

  rateLimiters(): OutboundRateLimiter[] {
    return [...this.limiters.values()];
  }
}
