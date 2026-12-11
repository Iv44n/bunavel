// Schema-first GraphQL: SDL from typeDefs/typePaths, resolvers bound by name.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Bunavel,
  Module,
  SetMetadata,
  UseGuards,
  inject,
  type Application,
  type CanActivate,
} from 'bunavel';
import {
  Args,
  Context,
  GraphQLModule,
  GraphQLScalarType,
  GraphQLSchemaHost,
  Kind,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
  type GqlExecutionContext,
  type GraphQLContext,
  type GraphQLModuleOptions,
} from 'bunavel/graphql';
import { z } from 'zod';
import { gql } from './fixtures/graphql';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bunavel-gql-sdl-'));
  await Bun.write(
    join(dir, 'base.graphql'),
    `scalar Upper
interface Node { id: ID! }
type Author implements Node { id: ID! name: String! shout: Upper! posts(first: Int = 10): [Post!]! }
type Post implements Node { id: ID! title: String! author: Author! }
type Query { author(id: ID!): Author node(id: ID!): Node }
`,
  );
  await Bun.write(
    join(dir, 'nested', 'posts.gql'),
    `extend type Query { posts: [Post!]! secret: String version: String! }
type Mutation { addPost(title: String!, authorId: ID!): Post! }
`,
  );
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const authors = [{ id: 'a1', name: 'Ada' }];
const posts = [
  { id: 'p1', title: 'One', authorId: 'a1' },
  { id: 'p2', title: 'Two', authorId: 'a1' },
];

// The function names graphql 16 and 17 both read (17 also has coerceOutputValue and co.).
const Upper = new GraphQLScalarType({
  name: 'Upper',
  serialize: (v) => String(v).toUpperCase(),
  parseValue: (v) => String(v),
  parseLiteral: (ast) => (ast.kind === Kind.STRING ? ast.value : undefined),
});

const ROLE = Symbol('role');

class RoleGuard implements CanActivate<GqlExecutionContext> {
  canActivate(ctx: GqlExecutionContext) {
    const role = ctx.route.metadata.get(ROLE);

    return role === undefined || ctx.headers.get('x-role') === role;
  }
}

class Store {
  readonly posts = posts;
}

@Resolver('Author')
@UseGuards(RoleGuard)
class AuthorResolver {
  private readonly store = inject(Store);

  @Query()
  @Args('id')
  author(id: string) {
    return authors.find((a) => a.id === id);
  }

  @Query('secret')
  @SetMetadata(ROLE, 'admin')
  hidden() {
    return 'classified';
  }

  @ResolveField('posts')
  @Parent()
  @Args('first')
  postsOf(author: { id: string }, first: number) {
    return this.store.posts.filter((p) => p.authorId === author.id).slice(0, first);
  }

  @ResolveField()
  @Parent()
  shout(author: { name: string }) {
    return author.name;
  }
}

@Resolver('Post')
class PostResolver {
  private readonly store = inject(Store);

  @Query()
  posts() {
    return this.store.posts;
  }

  @Query()
  @Args('id')
  node(id: string) {
    return authors.find((a) => a.id === id) ?? this.store.posts.find((p) => p.id === id);
  }

  @ResolveField()
  @Parent()
  author(post: { authorId: string }) {
    return authors.find((a) => a.id === post.authorId);
  }

  @Mutation()
  @Args({ schema: z.object({ title: z.string().min(3), authorId: z.string() }) })
  @Context('tenant')
  addPost(input: { title: string; authorId: string }, tenant: string) {
    const post = {
      id: `p${this.store.posts.length + 1}`,
      title: `${input.title} (${tenant})`,
      authorId: input.authorId,
    };

    this.store.posts.push(post);

    return post;
  }
}

const options = (): GraphQLModuleOptions => ({
  typePaths: [join(dir, '**/*.{graphql,gql}')],
  resolvers: {
    Upper,
    Node: {
      __resolveType: (value: unknown) => ('title' in (value as object) ? 'Post' : 'Author'),
    },
    Query: { version: () => '1.0' },
  },
  context: ({ http }: GraphQLContext) => ({ tenant: http.req.headers.get('x-tenant') ?? 'none' }),
});

let app: Application;

beforeAll(async () => {
  @Module({
    imports: [GraphQLModule.forRoot(options())],
    providers: [Store, AuthorResolver, PostResolver],
  })
  class AppModule {}
  app = await Bunavel.create(AppModule);
  await app.init();
});
afterAll(() => app.close());

describe('schema-first', () => {
  test('the schema is the SDL of every typePaths file, extensions merged', () => {
    const sdl = app.get(GraphQLSchemaHost).printSchema();

    expect(sdl).toContain(
      'type Query {\n  author(id: ID!): Author\n  node(id: ID!): Node\n  posts: [Post!]!',
    );
    expect(sdl).toContain('type Mutation {');
  });

  test('queries and field resolvers are bound by name', async () => {
    const { body } = await gql(
      app,
      '{ author(id: "a1") { name shout posts(first: 1) { title author { name } } } posts { id } version }',
    );

    expect(body.errors).toBeUndefined();
    expect(body.data).toEqual({
      author: { name: 'Ada', shout: 'ADA', posts: [{ title: 'One', author: { name: 'Ada' } }] },
      posts: [{ id: 'p1' }, { id: 'p2' }],
      version: '1.0',
    });
  });

  test('__resolveType from resolvers picks the interface type', async () => {
    const { body } = await gql(
      app,
      '{ a: node(id: "a1") { __typename id } p: node(id: "p2") { __typename ... on Post { title } } }',
    );

    expect(body.data).toEqual({
      a: { __typename: 'Author', id: 'a1' },
      p: { __typename: 'Post', title: 'Two' },
    });
  });

  test('guards and metadata on schema-first resolvers', async () => {
    expect((await gql(app, '{ secret }')).body.errors![0].extensions.code).toBe('FORBIDDEN');
    expect((await gql(app, '{ secret }', undefined, { 'x-role': 'admin' })).body.data).toEqual({
      secret: 'classified',
    });
  });

  test('a mutation with a schema on all arguments and a context property', async () => {
    const ok = await gql(
      app,
      'mutation { addPost(title: "Three", authorId: "a1") { title } }',
      undefined,
      { 'x-tenant': 'acme' },
    );

    expect(ok.body.data).toEqual({ addPost: { title: 'Three (acme)' } });
    const bad = await gql(app, 'mutation { addPost(title: "x", authorId: "a1") { title } }');

    expect(bad.body.errors![0].extensions).toMatchObject({
      code: 'BAD_USER_INPUT',
      issues: [{ in: 'args', path: 'title' }],
    });
  });

  test('typeDefs strings work alone', async () => {
    @Resolver()
    class Hello {
      @Query()
      @Args('name')
      hello(name: string) {
        return `hello ${name}`;
      }
    }
    @Module({
      imports: [
        GraphQLModule.forRoot({ typeDefs: ['type Query { hello(name: String!): String! }'] }),
      ],
      providers: [Hello],
    })
    class M {}
    const a = await Bunavel.create(M);

    try {
      expect((await gql(a, '{ hello(name: "Ada") }')).body.data).toEqual({ hello: 'hello Ada' });
    } finally {
      await a.close();
    }
  });
});

describe('schema-first boot errors', () => {
  const boot = async (providers: Function[], opts: GraphQLModuleOptions) => {
    @Module({ imports: [GraphQLModule.forRoot(opts)], providers: providers as never[] })
    class M {}
    const a = await Bunavel.create(M);

    try {
      await a.init();
    } finally {
      await a.close();
    }
  };

  test('a resolver for a field the SDL lacks', async () => {
    @Resolver()
    class R {
      @Query() missing() {
        return 1;
      }
    }
    await expect(boot([R], { typeDefs: 'type Query { a: Int }' })).rejects.toThrow(
      'R.missing (@Query): the SDL has no field Query.missing',
    );
  });

  test('a mutation without a Mutation type', async () => {
    @Resolver()
    class R {
      @Mutation() m() {
        return 1;
      }
    }
    await expect(boot([R], { typeDefs: 'type Query { a: Int }' })).rejects.toThrow(
      'the SDL has no mutation type',
    );
  });

  test('typePaths that match nothing, and bad resolvers entries', async () => {
    await expect(boot([], { typePaths: [join(dir, '*.nothing')] })).rejects.toThrow(
      'matches no files',
    );
    await expect(
      boot([], { typeDefs: 'type Query { a: Int }', resolvers: { Nope: {} } }),
    ).rejects.toThrow("the SDL has no type 'Nope'");
    await expect(
      boot([], { typeDefs: 'type Query { a: Int }', resolvers: { Query: { b: () => 1 } } }),
    ).rejects.toThrow('the SDL has no field Query.b');
    await expect(
      boot([], {
        typeDefs: 'type Query { a: Int }',
        resolvers: { Query: { __resolveType: () => 'x' } },
      }),
    ).rejects.toThrow('is not an interface or union');
  });

  test('invalid SDL', async () => {
    await expect(boot([], { typeDefs: 'type Query { a: Nope }' })).rejects.toThrow(
      'Unknown type "Nope"',
    );
  });
});
