import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { Page } from '../common/id.schema';
import { ProjectEvents } from '../events/project-events.service';
import { TasksService } from '../tasks/tasks.service';
import type { AuthUser } from '../users/interfaces/auth-user.interface';
import type { Comment } from './interfaces/comment.interface';

@Injectable()
export class CommentsService {
  private readonly sql = inject(Sql);
  private readonly tasks = inject(TasksService);
  private readonly events = inject(ProjectEvents);

  async add(taskId: number, author: AuthUser, body: string): Promise<Comment> {
    const task = await this.tasks.get(taskId, author);
    const [row] = await this.sql<Array<{ id: number; createdAt: Date }>>`
      insert into comments (task_id, author_id, body) values (${taskId}, ${author.id}, ${body})
      returning id, created_at as "createdAt"`;
    const comment: Comment = {
      id: row!.id,
      taskId,
      author: { id: author.id, name: author.name },
      body,
      createdAt: row!.createdAt,
    };

    this.events.publish(task.projectId, 'comment.added', comment);

    return comment;
  }

  async list(taskId: number, user: AuthUser, page: Page): Promise<Comment[]> {
    await this.tasks.get(taskId, user);

    const rows = await this.sql<
      Array<Omit<Comment, 'author'> & { authorName: string; authorId: number }>
    >`
      select c.id, c.task_id as "taskId", c.body, c.created_at as "createdAt",
        u.id as "authorId", u.name as "authorName"
      from comments c join users u on u.id = c.author_id
      where c.task_id = ${taskId} and c.id > ${page.after ?? 0}
      order by c.id
      limit ${page.limit}`;

    return rows.map(({ authorId, authorName, ...comment }) => ({
      ...comment,
      author: { id: authorId, name: authorName },
    }));
  }
}
