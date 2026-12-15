import { Module, type ConfiguresMiddleware, type MiddlewareConsumer } from 'bunavel';
import { ChirpsModule } from './chirps/chirps.module';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { apiCors } from './http/kernel.middleware';

@Module({
  imports: [DatabaseModule, ChirpsModule],
  controllers: [HealthController],
})
export class AppModule implements ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer) {
    // Every path under /api, 404s and 405s included.
    consumer.apply(apiCors).forRoutes('/api/*');
  }
}
