// Loaders, depth and complexity limits, PubSub, scalars and abstract-type resolution.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  Args,
  Context,
  DateTime,
  Field,
  GraphQLModule,
  ID,
  Int,
  InterfaceType,
  ObjectType,
  Parent,
  PubSub,
  Query,
  ResolveField,
  Resolver,
  createUnionType,
  defineLoader,
  registerEnumType,
  type GraphQLContext,
  type GraphQLModuleOptions,
} from 'bunavel/graphql';
import { gql } from './fixtures/graphql';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

async function create(providers: Function[], options: GraphQLModuleOptions = {}) {
  @Module({ imports: [GraphQLModule.forRoot(options)], providers: providers as never[] })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return app;
}

@ObjectType()
class User {
  @Field(() => ID) id!: string;
  @Field(String) name!: string;
}

@ObjectType()
class Post {
  @Field(() => ID) id!: string;
  @Field(String, { complexity: 5 }) body!: string;
  authorId!: string;
}

const batches: string[][] = [];

class Users {
  private readonly rows = new Map([
    ['u1', { id: 'u1', name: 'Ada' }],
    ['u2', { id: 'u2', name: 'Grace' }],
  ]);
  readonly byId = defineLoader(async (ids: string[]) => {
    batches.push([...ids]);

    return ids.map((id) => this.rows.get(id) ?? new Error(`no user ${id}`));
  });
  readonly byIdMap = defineLoader(
    async (ids: string[]) => {
      batches.push(['map', ...ids]);

      return new Map(ids.map((id) => [id, this.rows.get(id)!]));
    },
    { maxBatchSize: 2 },
  );
}

@Resolver(() => Post)
class PostResolver {
  private readonly users = inject(Users);

  @Query(() => [Post])
  posts(): Post[] {
    return ['u1', 'u2', 'u1', 'u3'].map((authorId, i) =>
      Object.assign(new Post(), { id: `p${i}`, body: 'x', authorId }),
    );
  }

  @ResolveField(() => User, { nullable: true })
  @Parent()
  @Context()
  author(post: Post, context: GraphQLContext) {
    return context.loader(this.users.byId).load(post.authorId);
  }

  @ResolveField(() => User, { nullable: true })
  @Parent()
  @Context()
  authorViaMap(post: Post, context: GraphQLContext) {
    return context.loader(this.users.byIdMap).load(post.authorId);
  }

  @Query(() => [Post])
  @Args('depth', () => [[Int]], { nullable: true })
  nested(): Post[] {
    return [];
  }
}

describe('loaders', () => {
  test('loads of one level batch into one call, deduplicated, once per request', async () => {
    batches.length = 0;
    const app = await create([Users, PostResolver]);

    app.onUnhandledError = () => {};

    const { body } = await gql(app, '{ posts { id author { name } } }');

    expect(
      body.data.posts.map((p: { author: { name: string } | null }) => p.author?.name ?? null),
    ).toEqual(['Ada', 'Grace', 'Ada', null]);
    expect(body.errors).toEqual([
      expect.objectContaining({
        path: ['posts', 3, 'author'],
        extensions: { code: 'INTERNAL_SERVER_ERROR' },
      }),
    ]);
    expect(batches).toEqual([['u1', 'u2', 'u3']]);
    batches.length = 0;
    await gql(app, '{ posts { author { id } } }');
    // A new request has a new cache.
    expect(batches).toEqual([['u1', 'u2', 'u3']]);
  });

  test('a Map result and maxBatchSize', async () => {
    batches.length = 0;
    const app = await create([Users, PostResolver]);

    app.onUnhandledError = () => {};

    const { body } = await gql(app, '{ posts { authorViaMap { name } } }');

    expect(body.data.posts.map((p: { authorViaMap: unknown }) => p.authorViaMap)).toEqual([
      { name: 'Ada' },
      { name: 'Grace' },
      { name: 'Ada' },
      null,
    ]);
    expect(batches).toEqual([
      ['map', 'u1', 'u2'],
      ['map', 'u3'],
    ]);
  });

  test('the Loader API directly', async () => {
    const calls: number[][] = [];
    const def = defineLoader(async (keys: number[]) => {
      calls.push(keys);

      return keys.map((k) => (k < 0 ? new Error('negative') : k * 2));
    });
    const { Loader } = await import('bunavel/graphql');
    const loader = new Loader(def, {} as GraphQLContext);

    expect(await Promise.all([loader.load(1), loader.load(2), loader.load(1)])).toEqual([2, 4, 2]);
    expect(calls).toEqual([[1, 2]]);
    loader.prime(5, 99);
    expect(await loader.load(5)).toBe(99);
    const many = await loader.loadMany([3, -1]);

    expect(many[0]).toBe(6);
    expect(many[1]).toBeInstanceOf(Error);
    loader.clear(1);
    await loader.load(1);
    expect(calls.at(-1)).toEqual([1]);
    const wrong = new Loader(
      defineLoader(async () => [1]),
      {} as GraphQLContext,
    );

    await expect(Promise.all([wrong.load('a'), wrong.load('b')])).rejects.toThrow(
      'one value per key (2)',
    );
    expect(() => defineLoader(async () => [], { maxBatchSize: 0 })).toThrow('maxBatchSize');
  });
});

describe('depth and complexity limits', () => {
  @ObjectType()
  class Tree {
    @Field(String) name!: string;
    @Field(() => Tree, { nullable: true }) child?: Tree;
  }
  @Resolver()
  class TreeResolver {
    @Query(() => Tree)
    tree(): Tree {
      return { name: 'root', child: { name: 'a', child: { name: 'b' } } };
    }
  }

  test('maxDepth rejects deeper operations, following fragments, ignoring introspection', async () => {
    const app = await create([TreeResolver], { maxDepth: 3 });

    expect((await gql(app, '{ tree { child { name } } }')).body.data).toEqual({
      tree: { child: { name: 'a' } },
    });
    const deep = await gql(app, '{ tree { child { child { name } } } }');

    expect(deep.body.errors).toEqual([
      expect.objectContaining({
        message: 'Operation depth exceeds the limit of 3',
        extensions: { code: 'QUERY_TOO_DEEP', limit: 3 },
      }),
    ]);
    const viaFragment = await gql(
      app,
      '{ tree { ...F } } fragment F on Tree { child { child { name } } }',
    );

    expect(viaFragment.body.errors![0].extensions.code).toBe('QUERY_TOO_DEEP');
    const introspection = await gql(
      app,
      '{ __schema { types { fields { type { ofType { name } } } } } }',
    );

    expect(introspection.body.errors).toBeUndefined();
  });

  test('maxComplexity counts fields, with per-field complexity', async () => {
    const app = await create([Users, PostResolver], { maxComplexity: 9 });

    // posts (1) + id (1) + body (5) = 7
    expect((await gql(app, '{ posts { id body } }')).body.errors).toBeUndefined();
    const heavy = await gql(app, '{ posts { id body author { id name } } }');

    expect(heavy.body.errors![0]).toMatchObject({
      message: 'Operation complexity exceeds the limit of 9',
      extensions: { code: 'QUERY_TOO_COMPLEX' },
    });
  });

  test('custom validation rules', async () => {
    const { GraphQLError } = await import('bunavel/graphql');
    const app = await create([TreeResolver], {
      validationRules: [
        (ctx) => ({
          Field(node) {
            if (node.name.value === 'child') ctx.reportError(new GraphQLError('no children'));
          },
        }),
      ],
    });

    expect((await gql(app, '{ tree { child { name } } }')).body.errors![0].message).toBe(
      'no children',
    );
  });

  test('bad limits fail', async () => {
    const { depthLimit, complexityLimit } = await import('bunavel/graphql');

    expect(() => depthLimit(0)).toThrow('maxDepth');
    expect(() => complexityLimit(1.5)).toThrow('maxComplexity');
  });
});

describe('PubSub', () => {
  test('publish, multiple triggers, buffering and return()', async () => {
    const pubSub = new PubSub<{ a: number; b: number }>({ bufferSize: 2 });
    const it = pubSub.subscribe(['a', 'b']);

    expect(pubSub.publish('a', 1)).toBe(1);
    pubSub.publish('b', 2);
    pubSub.publish('a', 3);
    // Buffer of 2: the oldest event was dropped.
    expect((await it.next()).value).toBe(2);
    expect((await it.next()).value).toBe(3);
    const pending = it.next();

    pubSub.publish('b', 4);
    expect((await pending).value).toBe(4);
    const waiting = it.next();

    await it.return!();
    expect(await waiting).toEqual({ done: true, value: undefined });
    expect(pubSub.subscriberCount('a')).toBe(0);
    expect(pubSub.publish('a', 5)).toBe(0);
    expect(() => new PubSub({ bufferSize: 0 })).toThrow('bufferSize');
  });
});

describe('scalars, enums and abstract types', () => {
  enum Level {
    Low,
    High,
  }
  registerEnumType(Level, { name: 'Level' });

  @InterfaceType({ resolveType: (v) => ((v as { kind: string }).kind === 'dog' ? Dog : 'Cat') })
  abstract class Animal {
    @Field(String) name!: string;
  }
  @ObjectType({ implements: () => [Animal] })
  class Dog {
    @Field(String) name!: string;
    @Field(Boolean) barks!: boolean;
  }
  @ObjectType({ implements: () => [Animal] })
  class Cat {
    @Field(String) name!: string;
  }
  const Pet = createUnionType({
    name: 'Pet',
    types: () => [Dog, Cat] as const,
    resolveType: () => 'Cat',
  });

  @Resolver()
  class R {
    @Query(() => [Animal])
    animals() {
      return [
        { kind: 'dog', name: 'Rex', barks: true },
        { kind: 'cat', name: 'Tom' },
      ];
    }
    @Query(() => Pet)
    pet() {
      return { name: 'Tom' };
    }
    @Query(() => Level)
    @Args('level', () => Level)
    level(level: Level) {
      expect(level).toBe(Level.High);

      return level;
    }
    @Query(() => DateTime)
    @Args('at', () => Date)
    later(at: Date) {
      return new Date(at.getTime() + 1000);
    }
  }

  test('interface resolveType returning a class or a name; implementers join the schema', async () => {
    const app = await create([R]);
    const { body } = await gql(
      app,
      '{ animals { __typename name ... on Dog { barks } } pet { __typename } }',
    );

    expect(body.data).toEqual({
      animals: [
        { __typename: 'Dog', name: 'Rex', barks: true },
        { __typename: 'Cat', name: 'Tom' },
      ],
      pet: { __typename: 'Cat' },
    });
  });

  test('numeric enums use their keys', async () => {
    const app = await create([R]);

    expect((await gql(app, '{ level(level: High) }')).body.data).toEqual({ level: 'High' });
  });

  test('DateTime parses and serializes ISO strings', async () => {
    const app = await create([R]);

    expect((await gql(app, '{ later(at: "2026-01-01T00:00:00.000Z") }')).body.data).toEqual({
      later: '2026-01-01T00:00:01.000Z',
    });
    const bad = await gql(app, 'query ($at: DateTime!) { later(at: $at) }', { at: 'nope' });

    expect(bad.body.errors![0].message).toContain('DateTime must be an ISO 8601 date-time');
  });

  test('nested lists', async () => {
    const app = await create([Users, PostResolver]);
    const sdl = (await import('bunavel/graphql')).GraphQLSchemaHost;

    await app.init();
    expect(app.get(sdl).printSchema()).toContain('nested(depth: [[Int!]!]): [Post!]!');
  });
});
