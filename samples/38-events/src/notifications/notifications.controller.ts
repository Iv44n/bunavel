import { Controller, Get, inject } from 'bunavel';
import { NotificationsListener } from './notifications.listener';

@Controller('/notifications')
export class NotificationsController {
  private readonly notifications = inject(NotificationsListener);

  @Get('/')
  findAll() {
    return this.notifications.sent;
  }
}
