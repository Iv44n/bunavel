import { Module } from 'bunavel';
import { CatsModule } from './cats/cats.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [CatsModule],
  controllers: [HealthController],
})
export class AppModule {}
