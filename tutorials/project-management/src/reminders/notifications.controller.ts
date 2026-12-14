import { Controller, Get, NotFoundException, Post, UseGuards, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, desc, eq, sql } from 'drizzle-orm';
import { IdParams } from '../common/id.schema';
import type { Db } from '../database/db';
import { notifications } from '../database/schema';
import type { Notification } from './interfaces/notification.interface';

/** The signed-in user's reminders, kept until read. */
@Controller('/notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  @InjectDrizzle() private readonly db!: Db;

  /** Unread first, newest first within each. */
  @Get('/')
  async list(ctx: Ctx<'/'>): Promise<Notification[]> {
    return this.db
      .select({
        id: notifications.id,
        taskId: notifications.taskId,
        message: notifications.message,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .where(eq(notifications.userId, ctx.user!.id))
      .orderBy(sql`${notifications.readAt} is not null`, desc(notifications.id))
      .limit(100);
  }

  @Post('/:id/read', { params: IdParams })
  async read(ctx: Ctx<'/:id/read', { params: typeof IdParams }>) {
    // Scoped to the caller: someone else's notification id reads as missing.
    const rows = await this.db
      .update(notifications)
      .set({ readAt: sql`coalesce(${notifications.readAt}, now())` })
      .where(and(eq(notifications.id, ctx.params.id), eq(notifications.userId, ctx.user!.id)))
      .returning({ id: notifications.id });

    if (rows.length === 0) throw new NotFoundException(`Notification ${ctx.params.id} not found`);

    ctx.status(204);
  }
}
