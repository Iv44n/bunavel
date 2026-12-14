import { Module } from 'bunavel';
import { ReportsController } from './reports.controller';

@Module({
  controllers: [ReportsController],
})
export class ApiModule {}
