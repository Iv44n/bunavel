import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { Comment } from './models/comment.model';

@Injectable()
export class CommentsRepository {
  private readonly sql = inject(Sql);

  async create(postId: number, authorId: number, body: string): Promise<Comment> {
    const [comment] = await this.sql<Comment[]>`
      insert into comments (post_id, author_id, body) values (${postId}, ${authorId}, ${body})
      returning id::text, post_id::text as "postId", author_id as "authorId", body,
        created_at as "createdAt"`;

    return comment!;
  }

  /** The first `limit` comments of each of several posts, oldest first, in one query. */
  findFirstByPostIds(postIds: readonly number[], limit: number): Promise<Comment[]> {
    return this.sql<Comment[]>`
      select id::text, post_id::text as "postId", author_id as "authorId", body,
        created_at as "createdAt"
      from (
        select *, row_number() over (partition by post_id order by id) as position
        from comments where post_id = any(${this.sql.array([...postIds], 'INT')})
      ) numbered
      where position <= ${limit}
      order by post_id, id`;
  }
}
