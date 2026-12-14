import { Controller, Get, NotFoundException, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { Sql } from 'bunavel/sql';
import { IdParams } from '../common/id.schema';
import type { Notification } from './interfaces/notification.interface';

/** The signed-in user's reminders, kept until read. */
@Controller('/notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  private readonly sql = inject(Sql);

  @Get('/')
  list(ctx: Ctx<'/'>): Promise<Notification[]> {
    return this.sql<Notification[]>`
      select id, task_id as "taskId", message, created_at as "createdAt", read_at as "readAt"
      from notifications where user_id = ${ctx.user!.id}
      order by read_at is not null, id desc
      limit 100`;
  }

  @Post('/:id/read', { params: IdParams })
  async read(ctx: Ctx<'/:id/read', { params: typeof IdParams }>) {
    // Scoped to the caller: someone else's notification id reads as missing.
    const result = await this.sql`
      update notifications set read_at = coalesce(read_at, now())
      where id = ${ctx.params.id} and user_id = ${ctx.user!.id}`;

    if (result.count === 0) throw new NotFoundException(`Notification ${ctx.params.id} not found`);

    ctx.status(204);
  }
}
