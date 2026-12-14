import { Module } from 'bunavel';
import { NotificationsController } from './notifications.controller';
import { NotificationsHub } from './notifications.hub';

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsHub],
  // Exported so other modules (a queue worker, a webhook handler) can publish.
  exports: [NotificationsHub],
})
export class NotificationsModule {}
