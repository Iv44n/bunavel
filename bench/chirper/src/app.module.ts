import { Module, cors, type ConfiguresMiddleware, type MiddlewareConsumer } from 'bunavel';
import { ChirpsModule } from './chirps/chirps.module';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [DatabaseModule, ChirpsModule],
  controllers: [HealthController],
})
export class AppModule implements ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer) {
    // Any origin on every path under /api: errors, 404s, 405s and the host check's 400 included.
    // The production app's CORS sends this Vary on every API response.
    consumer
      .apply(cors({ vary: ['access-control-request-method', 'access-control-request-headers'] }))
      .forRoutes('/api/*');
  }
}
