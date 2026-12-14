import { expect, test } from 'bun:test';
import { HealthCheckService, HealthModule } from 'bunavel/health';
import { Test } from 'bunavel/testing';
import { maintenanceCheck } from '../src/maintenance/maintenance.indicator';
import { MaintenanceModule } from '../src/maintenance/maintenance.module';
import { MaintenanceService } from '../src/maintenance/maintenance.service';

// The indicator on its own, through HealthCheckService: no database or Redis involved.
test('the maintenance indicator goes down while maintenance is on', async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [HealthModule.forRoot({ path: null, logger: false }), MaintenanceModule],
  }).compile();
  const health = moduleRef.get(HealthCheckService);
  const maintenance = moduleRef.get(MaintenanceService);

  expect(await health.check([maintenanceCheck])).toMatchObject({
    status: 'ok',
    info: { maintenance: { status: 'up', enabled: false } },
  });

  maintenance.set(true);

  const down = await health.check([maintenanceCheck]);

  expect(down.status).toBe('error');
  expect(down.error.maintenance).toMatchObject({
    status: 'down',
    message: 'instance is in maintenance',
  });
  await moduleRef.close();
});

test('the maintenance indicator is down when its module is missing', async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [HealthModule.forRoot({ path: null, logger: false })],
  }).compile();
  const result = await moduleRef.get(HealthCheckService).check([maintenanceCheck]);

  expect(result.error.maintenance).toMatchObject({
    status: 'down',
    message: 'MaintenanceModule is not registered',
  });
  await moduleRef.close();
});
