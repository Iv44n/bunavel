import { Module } from 'bunavel';
import { HealthController } from './health.controller';

@Module({ controllers: [HealthController] })
export class HealthModule {}
