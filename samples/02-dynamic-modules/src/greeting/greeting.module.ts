import { Module } from 'bunavel';
import { GreetingController } from './greeting.controller';

@Module({
  controllers: [GreetingController],
})
export class GreetingModule {}
