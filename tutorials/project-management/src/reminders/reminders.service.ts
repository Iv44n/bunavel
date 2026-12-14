import { Injectable, inject } from 'bunavel';
import { InjectDrizzle, InjectTransactionHost, type DrizzleTransactionHost } from 'bunavel/drizzle';
import { Cron } from 'bunavel/schedule';
import { and, asc, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import { AppConfig } from '../config/app.config';
import type { Db } from '../database/db';
import { notifications, tasks } from '../database/schema';
import { ProjectEvents } from '../events/project-events.service';
import type { DueTask } from './interfaces/notification.interface';

/**
 * Tasks claimed per transaction. A backlog (the job was down for a day, say) is claimed in
 * batches, so no statement carries more than a few thousand parameters: Postgres allows 65535
 * per statement, and the notifications insert sends three per task.
 */
export const CLAIM_BATCH = 500;

@Injectable()
export class RemindersService {
  @InjectDrizzle() private readonly db!: Db;
  @InjectTransactionHost() private readonly host!: DrizzleTransactionHost<Db>;
  private readonly events = inject(ProjectEvents);
  private readonly leadMinutes = inject(AppConfig).REMINDER_LEAD_MINUTES;

  /**
   * Every minute: claims the open, assigned tasks due within the lead time that haven't been
   * reminded, notifies their assignees, and tells the projects' live streams. An unassigned task
   * waits: assigning it later makes it due a reminder.
   *
   * The notifications are written in the claim's transaction: a crash between the two can't
   * lose a reminder. Up to CLAIM_BATCH tasks are claimed at a time, each batch in its own
   * transaction, until none are left.
   */
  @Cron('* * * * *', { name: 'task-reminders' })
  async sendDueReminders(): Promise<DueTask[]> {
    const due: DueTask[] = [];

    for (;;) {
      const batch = await this.claimBatch();

      due.push(...batch);

      if (batch.length < CLAIM_BATCH) return due;
    }
  }

  /** Claims one batch and stores its notifications, then announces them after the commit. */
  private async claimBatch(): Promise<DueTask[]> {
    const due = await this.host.withTransaction(async () => {
      const claimed = await this.claimDue();

      if (claimed.length > 0) {
        await this.db.insert(notifications).values(
          claimed.map((task) => ({
            userId: task.assigneeId,
            taskId: task.id,
            message: reminderText(task),
          })),
        );
      }

      return claimed;
    });

    // After the commit: only reminders that were stored are announced.
    for (const task of due) this.events.publish(task.projectId, 'task.reminder', task);

    return due;
  }

  /**
   * One UPDATE ... RETURNING, so when several instances of the app run this job at the same
   * minute, each task is claimed by exactly one of them. The subquery locks the rows it picks
   * and skips those another instance has locked, instead of waiting for them. It picks the
   * earliest due first, at most CLAIM_BATCH of them.
   */
  private async claimDue(): Promise<DueTask[]> {
    const claimable = this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          isNull(tasks.remindedAt),
          ne(tasks.status, 'done'),
          isNotNull(tasks.assigneeId),
          lte(tasks.dueAt, sql`now() + make_interval(mins => ${this.leadMinutes})`),
        ),
      )
      .orderBy(asc(tasks.dueAt))
      .limit(CLAIM_BATCH)
      .for('update', { skipLocked: true });

    const claimed = await this.db
      .update(tasks)
      .set({ remindedAt: sql`now()` })
      .where(inArray(tasks.id, claimable))
      .returning({
        id: tasks.id,
        projectId: tasks.projectId,
        title: tasks.title,
        dueAt: tasks.dueAt,
        assigneeId: tasks.assigneeId,
      });

    // The subquery only picks tasks with an assignee and a due date.
    return claimed.map((task) => ({ ...task, dueAt: task.dueAt!, assigneeId: task.assigneeId! }));
  }
}

function reminderText(task: DueTask): string {
  return `"${task.title}" is due at ${task.dueAt.toISOString()}`;
}
