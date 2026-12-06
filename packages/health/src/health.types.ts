import type { HealthIndicator } from './interfaces/indicator.interface';

/** Overall status. `shutting_down` is reported (503) once the app has started closing. */
export type HealthStatus = 'ok' | 'error' | 'shutting_down';

/** One indicator's state, plus whatever data it reports (`message` when down). */
export type HealthIndicatorDetails = { status: 'up' | 'down'; [key: string]: unknown };

/** Indicator states by name, as in `info`, `error` and `details`. */
export type HealthIndicatorResult = Record<string, HealthIndicatorDetails>;

/** Extra data reported with an indicator's status. */
export type HealthData = Record<string, unknown>;

/**
 * A Terminus-style indicator function: resolves to `{ [name]: { status, ...data } }`.
 * One that throws is reported down under its function name (or `check<index>`).
 */
export type HealthIndicatorFunction = () => HealthIndicatorResult | Promise<HealthIndicatorResult>;

/** What `HealthCheckService.check()` and `forRoot({ checks })` take. */
export type HealthCheck = HealthIndicator | HealthIndicatorFunction;

/** A byte count, or a string like `'150mb'` / `'1.5GB'` (binary units, like Terminus). */
export type ByteSize =
  | number
  | `${number}${'b' | 'kb' | 'mb' | 'gb' | 'tb' | 'B' | 'KB' | 'MB' | 'GB' | 'TB'}`;
