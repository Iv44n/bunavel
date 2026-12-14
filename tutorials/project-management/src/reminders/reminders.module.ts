import { Module } from 'bunavel';
import { NotificationsController } from './notifications.controller';
import { RemindersService } from './reminders.service';

@Module({
  controllers: [NotificationsController],
  providers: [RemindersService],
})
export class RemindersModule {}
