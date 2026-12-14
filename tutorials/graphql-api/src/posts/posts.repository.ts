import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { CreatePost } from './dto/create-post.input';
import type { Post } from './models/post.model';
import type { FeedCursor } from './utils/cursor';

@Injectable()
export class PostsRepository {
  private readonly sql = inject(Sql);

  async create(authorId: number, input: CreatePost): Promise<Post> {
    const [post] = await this.sql<Post[]>`
      insert into posts (author_id, title, body) values (${authorId}, ${input.title}, ${input.body})
      returning id::text, author_id as "authorId", title, body,
        published_at as "publishedAt", created_at as "createdAt"`;

    return post!;
  }

  async findById(id: number): Promise<Post | undefined> {
    const [post] = await this.sql<Post[]>`
      select id::text, author_id as "authorId", title, body,
        published_at as "publishedAt", created_at as "createdAt"
      from posts where id = ${id}`;

    return post;
  }

  /**
   * Publishes the author's draft. The time is cut to milliseconds, what a JavaScript Date and so
   * a cursor can hold, so cursors compare exactly with the stored value.
   */
  async publish(id: number, authorId: number): Promise<Post | undefined> {
    const [post] = await this.sql<Post[]>`
      update posts set published_at = date_trunc('milliseconds', now())
      where id = ${id} and author_id = ${authorId} and published_at is null
      returning id::text, author_id as "authorId", title, body,
        published_at as "publishedAt", created_at as "createdAt"`;

    return post;
  }

  /** Published posts, newest first, after the cursor: a keyset page, as fast on page 500 as on 1. */
  feed(limit: number, after?: FeedCursor): Promise<Post[]> {
    const before = after
      ? this.sql`and (published_at, id) < (${after.publishedAt}, ${after.id})`
      : this.sql``;

    return this.sql<Post[]>`
      select id::text, author_id as "authorId", title, body,
        published_at as "publishedAt", created_at as "createdAt"
      from posts
      where published_at is not null ${before}
      order by published_at desc, id desc
      limit ${limit}`;
  }

  drafts(authorId: number): Promise<Post[]> {
    return this.sql<Post[]>`
      select id::text, author_id as "authorId", title, body,
        published_at as "publishedAt", created_at as "createdAt"
      from posts where author_id = ${authorId} and published_at is null
      order by id desc`;
  }
}
