import { Injectable, inject } from 'bunavel';
import { Cron } from 'bunavel/schedule';
import { Sql } from 'bunavel/sql';
import { AppConfig } from '../config/app.config';
import { ProjectEvents } from '../events/project-events.service';
import type { DueTask } from './interfaces/notification.interface';

@Injectable()
export class RemindersService {
  private readonly sql = inject(Sql);
  private readonly events = inject(ProjectEvents);
  private readonly leadMinutes = inject(AppConfig).REMINDER_LEAD_MINUTES;

  /**
   * Every minute: claims the open, assigned tasks due within the lead time that haven't been
   * reminded, notifies their assignees, and tells the projects' live streams. An unassigned task
   * waits: assigning it later makes it due a reminder.
   *
   * The claim is one UPDATE ... RETURNING, so when several instances of the app run this job at
   * the same minute, each task is claimed by exactly one of them. The notifications are written
   * in the same transaction: a crash between the two can't lose a reminder.
   */
  @Cron('* * * * *', { name: 'task-reminders' })
  async sendDueReminders(): Promise<DueTask[]> {
    const due = await this.sql.begin(async (tx) => {
      const tasks = await tx<DueTask[]>`
        update tasks set reminded_at = now()
        where reminded_at is null and status <> 'done' and assignee_id is not null
          and due_at <= now() + make_interval(mins => ${this.leadMinutes})
        returning id, project_id as "projectId", title, due_at as "dueAt",
          assignee_id as "assigneeId"`;

      for (const task of tasks) {
        await tx`
          insert into notifications (user_id, task_id, message)
          values (${task.assigneeId}, ${task.id}, ${reminderText(task)})`;
      }

      return tasks;
    });

    // After the commit: only reminders that were stored are announced.
    for (const task of due) this.events.publish(task.projectId, 'task.reminder', task);

    return due;
  }
}

function reminderText(task: DueTask): string {
  return `"${task.title}" is due at ${task.dueAt.toISOString()}`;
}
