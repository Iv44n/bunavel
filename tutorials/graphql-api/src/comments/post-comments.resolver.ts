import { inject } from 'bunavel';
import {
  Args,
  Context,
  Int,
  Parent,
  ResolveField,
  Resolver,
  type GraphQLContext,
} from 'bunavel/graphql';
import { z } from 'zod';
import { Post } from '../posts/models/post.model';
import { CommentsService } from './comments.service';
import { Comment } from './models/comment.model';

const FirstSchema = z.number().int().min(1).max(50);

/** Adds `comments` to the Post type, from the module that owns comments. */
@Resolver(() => Post)
export class PostCommentsResolver {
  private readonly commentsService = inject(CommentsService);

  // At most 50 per post, so a feed page can't pull in every comment ever written.
  @ResolveField(() => [Comment], { description: 'The first comments, oldest first', complexity: 5 })
  @Parent()
  @Args('first', () => Int, { defaultValue: 20, schema: FirstSchema })
  @Context()
  comments(post: Post, first: number, context: GraphQLContext): Promise<Comment[]> {
    return context.loader(this.commentsService.firstByPost).load(`${post.id}:${first}`);
  }
}
