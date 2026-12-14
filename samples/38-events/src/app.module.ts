import { Module } from 'bunavel';
import { EventsModule } from 'bunavel/events';
import { AuditModule } from './audit/audit.module';
import { CatsModule } from './cats/cats.module';
import { NotificationsModule } from './notifications/notifications.module';

// EventsModule is global: every module can emit and listen. Wildcards are on by default.
@Module({
  imports: [EventsModule.forRoot(), CatsModule, NotificationsModule, AuditModule],
})
export class AppModule {}
