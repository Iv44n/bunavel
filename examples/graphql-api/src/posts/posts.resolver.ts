import { UseGuards, inject } from 'bunavel';
import {
  Args,
  Context,
  ID,
  Int,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
  type GraphQLContext,
} from 'bunavel/graphql';
import { z } from 'zod';
import { IdSchema } from '../common/id.schema';
import { AllowAnonymous } from '../users/decorators/allow-anonymous.decorator';
import { SessionGuard } from '../users/guards/session.guard';
import { User } from '../users/models/user.model';
import { UsersService } from '../users/users.service';
import { currentUser } from '../users/utils/current-user';
import { CreatePostInput, CreatePostSchema, type CreatePost } from './dto/create-post.input';
import { PostConnection } from './models/post-connection.model';
import { Post } from './models/post.model';
import { PostsService } from './posts.service';
import { AfterSchema, type FeedCursor } from './utils/cursor';

const FirstSchema = z.number().int().min(1).max(50);

@Resolver(() => Post)
export class PostsResolver {
  private readonly posts = inject(PostsService);
  private readonly users = inject(UsersService);

  // A page costs more than a field: maxComplexity in AppModule bounds what one request may ask.
  @Query(() => PostConnection, { description: 'Published posts, newest first', complexity: 10 })
  @Args('first', () => Int, { defaultValue: 10, schema: FirstSchema })
  @Args('after', () => String, { nullable: true, schema: AfterSchema })
  feed(first: number, after: FeedCursor | undefined): Promise<PostConnection> {
    return this.posts.feed(first, after);
  }

  // @AllowAnonymous() lets readers without a token in; the viewer is resolved when there is one.
  @Query(() => Post, { nullable: true, description: 'A published post, or your own draft' })
  @UseGuards(SessionGuard)
  @AllowAnonymous()
  @Args('id', () => ID, { schema: IdSchema })
  @Context()
  post(id: number, context: GraphQLContext): Promise<Post | undefined> {
    return this.posts.findVisible(id, context.http.user);
  }

  @Query(() => [Post], { description: 'Your unpublished posts' })
  @UseGuards(SessionGuard)
  @Context()
  myDrafts(context: GraphQLContext): Promise<Post[]> {
    return this.posts.drafts(currentUser(context));
  }

  @Mutation(() => Post, { description: 'Write a draft' })
  @UseGuards(SessionGuard)
  @Args('input', () => CreatePostInput, { schema: CreatePostSchema })
  @Context()
  createPost(input: CreatePost, context: GraphQLContext): Promise<Post> {
    return this.posts.create(currentUser(context), input);
  }

  @Mutation(() => Post, { description: 'Publish one of your drafts' })
  @UseGuards(SessionGuard)
  @Args('id', () => ID, { schema: IdSchema })
  @Context()
  publishPost(id: number, context: GraphQLContext): Promise<Post> {
    return this.posts.publish(currentUser(context), id);
  }

  // Runs once per post; the loader collects a level's author ids into one query.
  @ResolveField(() => User)
  @Parent()
  @Context()
  author(post: Post, context: GraphQLContext): Promise<User> {
    return context.loader(this.users.byId).load(String(post.authorId));
  }
}
