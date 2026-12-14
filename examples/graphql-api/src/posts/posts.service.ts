import { Injectable, NotFoundException, inject } from 'bunavel';
import type { AuthUser } from '../users/interfaces/auth-user.interface';
import type { CreatePost } from './dto/create-post.input';
import type { PostConnection } from './models/post-connection.model';
import type { Post } from './models/post.model';
import { PostsRepository } from './posts.repository';
import { encodeCursor, type FeedCursor } from './utils/cursor';

@Injectable()
export class PostsService {
  private readonly posts = inject(PostsRepository);

  create(author: AuthUser, input: CreatePost): Promise<Post> {
    return this.posts.create(author.id, input);
  }

  async publish(author: AuthUser, id: number): Promise<Post> {
    const post = await this.posts.publish(id, author.id);

    // Someone else's post, a missing one and one already published read the same.
    if (!post) throw new NotFoundException(`No draft ${id} of yours to publish`);

    return post;
  }

  /** A published post, or a draft when its author asks. Anyone else gets nothing. */
  async findVisible(id: number, viewer: AuthUser | undefined): Promise<Post | undefined> {
    const post = await this.posts.findById(id);

    if (!post) return undefined;

    if (post.publishedAt === null && post.authorId !== viewer?.id) return undefined;

    return post;
  }

  async findPublished(id: number): Promise<Post> {
    const post = await this.posts.findById(id);

    if (!post || post.publishedAt === null) throw new NotFoundException(`Post ${id} not found`);

    return post;
  }

  /** One page of the feed. It reads one row more than asked, to know whether a next page exists. */
  async feed(first: number, after?: FeedCursor): Promise<PostConnection> {
    const rows = await this.posts.feed(first + 1, after);
    const page = rows.slice(0, first);
    const edges = page.map((node) => ({
      node,
      cursor: encodeCursor({ publishedAt: node.publishedAt!, id: Number(node.id) }),
    }));

    return {
      edges,
      pageInfo: { hasNextPage: rows.length > first, endCursor: edges.at(-1)?.cursor ?? null },
    };
  }

  drafts(author: AuthUser): Promise<Post[]> {
    return this.posts.drafts(author.id);
  }
}
