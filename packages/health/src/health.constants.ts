import { InjectionToken } from '@bunavel/core';
import type { HealthModuleOptions } from './interfaces/health-module-options.interface';

/** @internal The options given to `HealthModule.forRoot()`. */
export const HEALTH_OPTIONS = new InjectionToken<HealthModuleOptions>('HealthModuleOptions');

/** @internal Default ms per check. */
export const DEFAULT_TIMEOUT = 1000;

/** @internal Default ms a readiness result is reused for. */
export const DEFAULT_CACHE_TTL = 1000;

/** @internal Default endpoint prefix. */
export const DEFAULT_PATH = '/health';
