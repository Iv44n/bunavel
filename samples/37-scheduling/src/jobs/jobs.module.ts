import { Module } from 'bunavel';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';
import { RemindersController } from './reminders.controller';
import { RemindersService } from './reminders.service';

@Module({
  controllers: [JobsController, RemindersController],
  providers: [JobsService, RemindersService],
})
export class JobsModule {}
