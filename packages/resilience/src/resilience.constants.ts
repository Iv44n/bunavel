import { InjectionToken } from '@bunavel/core';
import type { LayerKey } from './interfaces/layer.interface';
import type { ResolvedResilienceOptions } from './interfaces/resolved-resilience-options.interface';

export const RESILIENCE_OPTIONS = new InjectionToken<ResolvedResilienceOptions>(
  'RESILIENCE_OPTIONS',
);

/** setTimeout clamps anything above 2^31-1 ms to ~1 ms: refuse such delays at config time. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

// Other packages' metadata, read through their global symbols (no import needed).
export const ROUTES = Symbol.for('bunavel:routes');
export const GATEWAY = Symbol.for('bunavel:gateway');
export const MESSAGES = Symbol.for('bunavel:messages');
export const PROCESSOR = Symbol.for('bunavel:queue:processor');
export const PROCESS = Symbol.for('bunavel:queue:process');
export const CLASS_LAYER = Symbol.for('bunavel:resilience:class');

export const LABEL: Record<LayerKey, string> = {
  retry: '@Retry',
  timeout: '@Timeout',
  circuitBreaker: '@CircuitBreaker',
  bulkhead: '@Bulkhead',
  preset: '@Resilience',
  fallback: '@Fallback',
};

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
