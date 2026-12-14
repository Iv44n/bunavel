import { Module } from 'bunavel';
import { NotificationsController } from './notifications.controller';
import { NotificationsListener } from './notifications.listener';

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsListener],
})
export class NotificationsModule {}
