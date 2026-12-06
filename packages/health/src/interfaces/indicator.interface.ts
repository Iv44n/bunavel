import type { Token } from '@bunavel/core';
import type { HealthData } from '../health.types';

/** What an indicator gets when it runs. */
export interface HealthCheckContext {
  /** Aborted when the check's timeout passes: hand it to fetch, or cancel the work on it. */
  readonly signal: AbortSignal;
  /** ms this run may take before the signal aborts (for an inner deadline that leaves time to report partial data). */
  readonly timeout: number;
  /**
   * A provider from the app, or undefined. Looked up from HealthModule first (its imports
   * and global modules), then in any module of the app, like Nest's `strict: false`.
   */
  resolve<T>(token: Token<T>): T | undefined;
}

/**
 * A health indicator. `check` resolving means up (its data is reported with the status);
 * throwing means down (`HealthCheckError` adds data). Every built-in returns one of these,
 * and `custom()` wraps a function.
 */
export interface HealthIndicator {
  /** The key in `info` / `error` / `details`. Unique within one check. */
  readonly name: string;
  /** ms; overrides HealthModule's `timeout` for this indicator. */
  readonly timeout?: number;
  check(context: HealthCheckContext): HealthData | void | Promise<HealthData | void>;
}

/** Options every built-in indicator takes. */
export interface IndicatorOptions {
  /** The key in the response. Each built-in has a default (`sql`, `redis`, ...). */
  name?: string;
  /** ms; overrides HealthModule's `timeout` for this indicator. */
  timeout?: number;
}
