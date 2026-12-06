import type { HealthData } from '../health.types';

/** Throw from an indicator to report it down with data: `throw new HealthCheckError('lagging', { lag })`. */
export class HealthCheckError extends Error {
  constructor(
    message: string,
    readonly data: HealthData = {},
  ) {
    super(message);
    this.name = 'HealthCheckError';
  }
}
