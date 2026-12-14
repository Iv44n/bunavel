import { UseGuards, inject } from 'bunavel';
import {
  Args,
  Context,
  ID,
  Mutation,
  Parent,
  ResolveField,
  Resolver,
  Subscription,
  type GraphQLContext,
} from 'bunavel/graphql';
import { IdSchema } from '../common/id.schema';
import { PostsService } from '../posts/posts.service';
import { SessionGuard } from '../users/guards/session.guard';
import { User } from '../users/models/user.model';
import { UsersService } from '../users/users.service';
import { currentUser } from '../users/utils/current-user';
import { CommentsService, type CommentEvents } from './comments.service';
import { AddCommentInput, AddCommentSchema, type AddComment } from './dto/add-comment.input';
import { Comment } from './models/comment.model';

@Resolver(() => Comment)
export class CommentsResolver {
  private readonly comments = inject(CommentsService);
  private readonly posts = inject(PostsService);
  private readonly users = inject(UsersService);

  @Mutation(() => Comment, { description: 'Comment on a published post' })
  @UseGuards(SessionGuard)
  @Args('input', () => AddCommentInput, { schema: AddCommentSchema })
  @Context()
  addComment(input: AddComment, context: GraphQLContext): Promise<Comment> {
    return this.comments.add(currentUser(context), input);
  }

  @Subscription(() => Comment, {
    description: 'New comments on one published post',
    filter: (payload: CommentEvents['commentAdded'], args: Record<string, unknown>) =>
      Number(payload.commentAdded.postId) === Number(args.postId),
  })
  @Args('postId', () => ID, { schema: IdSchema })
  async commentAdded(postId: number): Promise<AsyncIterable<CommentEvents['commentAdded']>> {
    // Fails the subscription with NOT_FOUND for drafts and unknown posts.
    await this.posts.findPublished(postId);

    // The PubSub iterator itself, not a generator around it: unsubscribing then removes the
    // subscriber at once, even while it waits for the next comment.
    return this.comments.pubSub.subscribe('commentAdded');
  }

  @ResolveField(() => User)
  @Parent()
  @Context()
  author(comment: Comment, context: GraphQLContext): Promise<User> {
    return context.loader(this.users.byId).load(String(comment.authorId));
  }
}
