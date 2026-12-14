import { Module } from 'bunavel';
import { ApiController } from './api.controller';

@Module({
  controllers: [ApiController],
})
export class ApiModule {}
