import type { CircuitBreakerStore } from './circuit-breaker-store.interface';
import type { PolicyOptions, ResilienceDefaults } from './policy-options.interface';
import type { ResilienceLogger } from './resilience-logger.interface';

export interface ResilienceModuleOptions {
  defaults?: ResilienceDefaults;
  /** Named stage sets for `@Resilience(name)` and `service.preset(name)`. */
  presets?: Record<string, PolicyOptions>;
  /** Map resilience errors to 504/503 responses. Default true. */
  mapErrors?: boolean;
  /** Default true: `inject(ResilienceService)` and the decorators' presets work in every module. */
  isGlobal?: boolean;
  /**
   * Logs breaker transitions (open as a warning). Default: the console. `false` silences it;
   * every event still reaches `service.onEvent()` and the EventEmitter.
   */
  logger?: ResilienceLogger | false;
  /**
   * Emit every event on `@bunavel/events`' EventEmitter as `resilience.<type>`
   * (`resilience.circuit-open`, ...) when EventsModule is in the app. Default true.
   */
  events?: boolean;
  /** Where breaker state lives. Default: in this process (`MemoryCircuitBreakerStore`). */
  store?: CircuitBreakerStore;
}
