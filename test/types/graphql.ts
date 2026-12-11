// Typechecked by tsconfig.types.json: what the GraphQL decorators and helpers accept and refuse.
import {
  UseFilters,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type Interceptor,
} from 'bunavel';
import {
  Args,
  Field,
  GqlExecutionContext,
  ID,
  ObjectType,
  PubSub,
  Query,
  ResolveField,
  Resolver,
  Subscription,
  createUnionType,
  defineLoader,
  type GraphQLContext,
  type UnionRef,
} from 'bunavel/graphql';
import { z } from 'zod';

@ObjectType()
class Book {
  @Field(() => ID) id!: string;
  @Field(String, { nullable: true }) title?: string | null;
  @Field({ type: () => [String] }) tags!: string[];
}

@ObjectType()
class Writer {
  @Field(String) name!: string;
}

// A union's ref carries the TypeScript type of its values.
const Result = createUnionType({ name: 'Result', types: () => [Book, Writer] as const });
const typed: UnionRef<Book | Writer> = Result;

void typed;

// Guards, interceptors and filters written for resolvers fit the shared decorators.
class GqlGuard implements CanActivate<GqlExecutionContext> {
  canActivate(ctx: GqlExecutionContext) {
    return ctx.getType() === 'graphql' && ctx.info.fieldName.length > 0;
  }
}
const timing: Interceptor<GqlExecutionContext> = { intercept: (_ctx, next) => next() };

@Resolver(() => Book)
@UseGuards(GqlGuard)
@UseInterceptors(timing)
@UseFilters({ catch: (_e: unknown, ctx: GqlExecutionContext) => ctx.parent })
export class BookResolver {
  readonly byId = defineLoader(async (ids: string[]) =>
    ids.map((id) => ({ id, tags: [] }) as Book),
  );

  @Query(() => [Result])
  search(): Array<Book | Writer> {
    return [];
  }

  @Query(() => Book)
  @Args('input', () => String, { schema: z.string().min(1) })
  one(input: string): Book {
    return { id: input, tags: [] };
  }

  @ResolveField('title')
  titleOf(ctx: GqlExecutionContext<{ upper?: boolean }, Book>): string | null | undefined {
    return ctx.args.upper ? ctx.parent.title?.toUpperCase() : ctx.parent.title;
  }

  @Subscription(() => Book, { filter: (payload: { id: string }, args) => payload.id === args.id })
  added() {
    return pubSub.subscribe('added');
  }

  async load(context: GraphQLContext): Promise<string> {
    const book: Book = await context.loader(this.byId).load('b1');

    return book.id;
  }
}

const pubSub = new PubSub<{ added: Book; removed: { id: string } }>();

pubSub.publish('added', { id: '1', tags: [] });
// @ts-expect-error: the payload must match the event map
pubSub.publish('removed', { title: 'x' });
// @ts-expect-error: unknown trigger
pubSub.subscribe('nope');

export class Misuse {
  // @ts-expect-error: @Query decorates methods only
  @Query(() => String) field = 1;

  // @ts-expect-error: an @Args schema must be a Standard Schema
  @Args('x', () => String, { schema: { parse: () => 1 } })
  x(_x: string) {}
}

// @ts-expect-error: a loader's batch function takes the keys array
defineLoader(async (id: string) => [id]);
