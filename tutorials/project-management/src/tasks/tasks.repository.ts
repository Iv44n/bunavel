import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { CreateTask, ListTasks, UpdateTask } from './dto/task.dto';
import type { Task } from './interfaces/task.interface';

@Injectable()
export class TasksRepository {
  private readonly sql = inject(Sql);

  async create(projectId: number, input: CreateTask): Promise<Task> {
    const [task] = await this.sql<Task[]>`
      insert into tasks (project_id, title, description, assignee_id, due_at)
      values (${projectId}, ${input.title}, ${input.description}, ${input.assigneeId}, ${input.dueAt})
      returning id, project_id as "projectId", title, description, status,
        assignee_id as "assigneeId", due_at as "dueAt",
        created_at as "createdAt", updated_at as "updatedAt"`;

    return task!;
  }

  async findById(id: number): Promise<Task | undefined> {
    const [task] = await this.sql<Task[]>`
      select id, project_id as "projectId", title, description, status,
        assignee_id as "assigneeId", due_at as "dueAt",
        created_at as "createdAt", updated_at as "updatedAt"
      from tasks where id = ${id}`;

    return task;
  }

  list(projectId: number, filter: ListTasks): Promise<Task[]> {
    const status = filter.status ? this.sql`and status = ${filter.status}` : this.sql``;
    const assignee = filter.assigneeId
      ? this.sql`and assignee_id = ${filter.assigneeId}`
      : this.sql``;
    const after = filter.after ? this.sql`and id > ${filter.after}` : this.sql``;

    return this.sql<Task[]>`
      select id, project_id as "projectId", title, description, status,
        assignee_id as "assigneeId", due_at as "dueAt",
        created_at as "createdAt", updated_at as "updatedAt"
      from tasks where project_id = ${projectId} ${status} ${assignee} ${after}
      order by id
      limit ${filter.limit}`;
  }

  /**
   * Applies the fields present in the patch. A new due date or a new assignee makes the task due
   * a reminder again.
   */
  async update(id: number, patch: UpdateTask): Promise<Task | undefined> {
    const columns: Record<string, unknown> = { updated_at: new Date() };

    if (patch.title !== undefined) columns.title = patch.title;

    if (patch.description !== undefined) columns.description = patch.description;

    if (patch.status !== undefined) columns.status = patch.status;

    if (patch.assigneeId !== undefined) {
      columns.assignee_id = patch.assigneeId;
      columns.reminded_at = null;
    }

    if (patch.dueAt !== undefined) {
      columns.due_at = patch.dueAt;
      columns.reminded_at = null;
    }

    const [task] = await this.sql<Task[]>`
      update tasks set ${this.sql(columns)} where id = ${id}
      returning id, project_id as "projectId", title, description, status,
        assignee_id as "assigneeId", due_at as "dueAt",
        created_at as "createdAt", updated_at as "updatedAt"`;

    return task;
  }

  async remove(id: number): Promise<void> {
    await this.sql`delete from tasks where id = ${id}`;
  }
}
