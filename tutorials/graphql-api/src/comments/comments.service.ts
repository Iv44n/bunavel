import { Injectable, inject } from 'bunavel';
import { PubSub, defineLoader } from 'bunavel/graphql';
import { PostsService } from '../posts/posts.service';
import type { AuthUser } from '../users/interfaces/auth-user.interface';
import { CommentsRepository } from './comments.repository';
import type { AddComment } from './dto/add-comment.input';
import type { Comment } from './models/comment.model';

export type CommentEvents = {
  commentAdded: { commentAdded: Comment };
};

@Injectable()
export class CommentsService {
  private readonly comments = inject(CommentsRepository);
  private readonly posts = inject(PostsService);
  readonly pubSub = new PubSub<CommentEvents>();

  /**
   * The first comments of every post on one level of a query, in one SQL query per page size.
   * A key is `postId:first`.
   */
  readonly firstByPost = defineLoader(async (keys: readonly string[]) => {
    const byLimit = Map.groupBy(keys, (key) => Number(key.split(':')[1]));
    const found = new Map<string, Comment[]>();

    for (const [limit, group] of byLimit) {
      const postIds = group.map((key) => Number(key.split(':')[0]));
      const rows = await this.comments.findFirstByPostIds(postIds, limit);

      for (const [postId, comments] of Map.groupBy(rows, (row) => row.postId)) {
        found.set(`${postId}:${limit}`, comments);
      }
    }

    return keys.map((key) => found.get(key) ?? []);
  });

  /** Comments go on published posts only; drafts stay private to their author. */
  async add(author: AuthUser, input: AddComment): Promise<Comment> {
    await this.posts.findPublished(input.postId);

    const comment = await this.comments.create(input.postId, author.id, input.body);

    this.pubSub.publish('commentAdded', { commentAdded: comment });

    return comment;
  }
}
