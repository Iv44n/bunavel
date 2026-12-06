import type { CircuitBreakerStore } from './circuit-breaker-store.interface';
import type { PolicyOptions, ResilienceDefaults } from './policy-options.interface';
import type { ResilienceLogger } from './resilience-logger.interface';

/** Normalized module options (what `RESILIENCE_OPTIONS` holds). */
export interface ResolvedResilienceOptions {
  defaults: ResilienceDefaults;
  presets: Readonly<Record<string, PolicyOptions>>;
  mapErrors: boolean;
  logger: ResilienceLogger | undefined;
  events: boolean;
  /** undefined: each ResilienceService keeps its own in-memory store. */
  store: CircuitBreakerStore | undefined;
}
