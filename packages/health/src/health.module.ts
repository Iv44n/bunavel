import { Module, type DynamicModule } from '@bunavel/core';
import { HEALTH_OPTIONS } from './health.constants';
import { HealthCheckService } from './health-check.service';
import type { HealthModuleOptions } from './interfaces/health-module-options.interface';
import { LivenessMount } from './mounts/liveness.mount';
import { ReadinessMount } from './mounts/readiness.mount';
import { validateOptions } from './utils/validate-options';

/**
 * Health endpoints for the whole app: `GET /health/live` (liveness: no dependencies) and
 * `GET /health/ready` (readiness: `checks`), answering `{ status, info, error, details }`
 * with a 200 or 503. `inject(HealthCheckService)` runs checks for your own endpoints.
 */
@Module({})
export class HealthModule {
  static forRoot(options: HealthModuleOptions = {}): DynamicModule {
    validateOptions(options);

    return {
      module: HealthModule,
      global: true,
      providers: [
        { provide: HEALTH_OPTIONS, useValue: options },
        HealthCheckService,
        LivenessMount,
        ReadinessMount,
      ],
      exports: [HealthCheckService],
    };
  }
}
