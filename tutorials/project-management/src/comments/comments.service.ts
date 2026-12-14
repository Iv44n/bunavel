import { Injectable, inject } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { Page } from '../common/id.schema';
import type { Db } from '../database/db';
import { comments, users } from '../database/schema';
import { ProjectEvents } from '../events/project-events.service';
import { TasksService } from '../tasks/tasks.service';
import type { AuthUser } from '../users/interfaces/auth-user.interface';
import type { Comment } from './interfaces/comment.interface';

@Injectable()
export class CommentsService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly tasks = inject(TasksService);
  private readonly events = inject(ProjectEvents);

  async add(taskId: number, author: AuthUser, body: string): Promise<Comment> {
    const task = await this.tasks.get(taskId, author);
    const [row] = await this.db
      .insert(comments)
      .values({ taskId, authorId: author.id, body })
      .returning({ id: comments.id, createdAt: comments.createdAt });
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

    const rows = await this.db
      .select({
        id: comments.id,
        taskId: comments.taskId,
        body: comments.body,
        createdAt: comments.createdAt,
        authorId: users.id,
        authorName: users.name,
      })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.authorId))
      .where(and(eq(comments.taskId, taskId), gt(comments.id, page.after ?? 0)))
      .orderBy(asc(comments.id))
      .limit(page.limit);

    return rows.map(({ authorId, authorName, ...comment }) => ({
      ...comment,
      author: { id: authorId, name: authorName },
    }));
  }
}
