import { HealthCheckError, type HealthIndicator } from 'bunavel/health';
import { MaintenanceService } from './maintenance.service';

/**
 * A reusable indicator: resolving means up (with data), throwing means down. `resolve()` finds a
 * provider anywhere in the app, so the indicator can live outside DI.
 */
export const maintenanceCheck: HealthIndicator = {
  name: 'maintenance',
  check({ resolve }) {
    const maintenance = resolve(MaintenanceService);

    // Down rather than up when the module is missing: a check that can't look is not a pass.
    if (!maintenance) throw new HealthCheckError('MaintenanceModule is not registered');

    if (maintenance.enabled) {
      throw new HealthCheckError('instance is in maintenance', {
        since: maintenance.startedAt?.toISOString(),
      });
    }

    return { enabled: false };
  },
};
