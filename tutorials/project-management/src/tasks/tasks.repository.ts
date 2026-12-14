import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { Db } from '../database/db';
import { tasks } from '../database/schema';
import type { CreateTask, ListTasks, UpdateTask } from './dto/task.dto';
import type { Task } from './interfaces/task.interface';

// What the API shows of a task (not reminded_at, the reminder job's bookkeeping).
const taskColumns = {
  id: tasks.id,
  projectId: tasks.projectId,
  title: tasks.title,
  description: tasks.description,
  status: tasks.status,
  assigneeId: tasks.assigneeId,
  dueAt: tasks.dueAt,
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
};

@Injectable()
export class TasksRepository {
  @InjectDrizzle() private readonly db!: Db;

  async create(projectId: number, input: CreateTask): Promise<Task> {
    const [task] = await this.db
      .insert(tasks)
      .values({ projectId, ...input })
      .returning(taskColumns);

    return task!;
  }

  async findById(id: number): Promise<Task | undefined> {
    const [task] = await this.db.select(taskColumns).from(tasks).where(eq(tasks.id, id));

    return task;
  }

  /**
   * One page of the project's tasks in id order: those after the id `after`. The filters that
   * aren't set are undefined, and `and()` leaves them out.
   */
  async list(projectId: number, filter: ListTasks): Promise<Task[]> {
    return this.db
      .select(taskColumns)
      .from(tasks)
      .where(
        and(
          eq(tasks.projectId, projectId),
          filter.status ? eq(tasks.status, filter.status) : undefined,
          filter.assigneeId ? eq(tasks.assigneeId, filter.assigneeId) : undefined,
          filter.after ? gt(tasks.id, filter.after) : undefined,
        ),
      )
      .orderBy(asc(tasks.id))
      .limit(filter.limit);
  }

  /**
   * Applies the fields present in the patch (Drizzle skips the undefined ones). A new due date
   * or a new assignee makes the task due a reminder again.
   */
  async update(id: number, patch: UpdateTask): Promise<Task | undefined> {
    const rearm = patch.assigneeId !== undefined || patch.dueAt !== undefined;
    const [task] = await this.db
      .update(tasks)
      .set({ ...patch, updatedAt: new Date(), ...(rearm && { remindedAt: null }) })
      .where(eq(tasks.id, id))
      .returning(taskColumns);

    return task;
  }

  async remove(id: number): Promise<void> {
    await this.db.delete(tasks).where(eq(tasks.id, id));
  }
}
