import { Module, type DynamicModule } from 'bunavel';
import { HealthModule, redisCheck, sqlCheck } from 'bunavel/health';
import { RedisModule } from 'bunavel/redis';
import { SqlModule } from 'bunavel/sql';
import { maintenanceCheck } from './maintenance/maintenance.indicator';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { StatusModule } from './status/status.module';

@Module({
  imports: [
    // `verifyConnection: false`: the app boots while a dependency is down, and readiness says so.
    SqlModule.forRootAsync({
      useFactory: () => ({
        url: process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel',
        verifyConnection: false,
      }),
    }),
    RedisModule.forRootAsync({
      useFactory: () => ({
        url: process.env.REDIS_URL ?? 'redis://localhost:6379',
        verifyConnection: false,
      }),
    }),
    MaintenanceModule,
    StatusModule,
  ],
})
export class AppModule {
  /** Adds the health endpoints, with options read now, at boot, rather than at import. */
  static forRoot(): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // Serves GET /health/live (no dependency checked) and GET /health/ready (these checks).
        HealthModule.forRoot({
          checks: [sqlCheck({ name: 'database' }), redisCheck({ name: 'cache' }), maintenanceCheck],
          timeout: 500,
          // Keep serving this long after SIGTERM, with readiness already failing.
          shutdownDelay: Number(process.env.SHUTDOWN_DELAY_MS ?? 0),
        }),
      ],
    };
  }
}
