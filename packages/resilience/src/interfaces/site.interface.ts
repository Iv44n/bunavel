import type { ResilienceService } from '../resilience.service';
import type { FallbackFn, Kind } from '../resilience.types';
import type { FallbackOptions } from './fallback-options.interface';
import type { Layer } from './layer.interface';
import type { Stages } from './stages.interface';

export interface ResolvedSite {
  kind: Kind;
  source: string;
  withRetry: Stages;
  withoutRetry: Stages;
  /** The retry came from a decorator (method or class), not a preset. */
  retryFromDecorator: boolean;
  idempotent: boolean;
  fallback:
    | { target: string | symbol | FallbackFn; handleIf: FallbackOptions['handleIf'] }
    | undefined;
  /** Nothing to do: call the method as is. */
  empty: boolean;
  /** The class chain has a class-level layer (calls are tracked to spot nested super calls). */
  layered: boolean;
  /** Without the class layer: for a call from an override of the same method (built lazily). */
  nested?: ResolvedSite;
}

/** One decorated method: the original function and what its own decorators ask for. */
export interface Site {
  key: string | symbol;
  original: (...args: unknown[]) => unknown;
  layer: Layer;
  /** Resolved per service (app) and per concrete class. */
  cache: WeakMap<ResilienceService, Map<Function, ResolvedSite>>;
  wrapper?: Function;
  /** The class whose prototype holds the wrapper (found on first use). */
  declaring?: Function;
  /** Already warned that a handler read the raw body, so it can't be retried. */
  warnedBody?: boolean;
}
