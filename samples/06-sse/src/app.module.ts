import { Module } from 'bunavel';
import { NotificationsModule } from './notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
})
export class AppModule {}
