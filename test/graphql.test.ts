// Code-first GraphQL: types, resolvers, field resolvers and the HTTP endpoint.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Bunavel,
  Injectable,
  Module,
  NotFoundException,
  Scope,
  inject,
  requestId,
  type Application,
} from 'bunavel';
import {
  Args,
  ArgsType,
  Context,
  Field,
  GraphQLModule,
  GraphQLSchemaHost,
  ID,
  Info,
  InputType,
  Int,
  InterfaceType,
  Mutation,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
  createUnionType,
  registerEnumType,
  type GraphQLContext,
  type GraphQLResolveInfo,
  type GqlExecutionContext,
} from 'bunavel/graphql';
import { gql } from './fixtures/graphql';

enum Difficulty {
  Easy = 'easy',
  Hard = 'hard',
}
registerEnumType(Difficulty, {
  name: 'Difficulty',
  description: 'How hard a recipe is',
  valuesMap: { Hard: { description: 'For experts' } },
});

@InterfaceType({ description: 'Something with an id' })
abstract class Node {
  @Field(() => ID) id!: string;
}

@ObjectType()
class Author extends Node {
  @Field(String) name!: string;
}

@ObjectType({ description: 'A recipe' })
class Recipe extends Node {
  @Field(String) title!: string;
  @Field(String, { nullable: true, description: 'Optional' }) notes?: string | null;
  @Field(() => [String]) tags!: string[];
  @Field(() => Int) servings!: number;
  @Field(() => Difficulty) difficulty!: Difficulty;
  @Field(() => Date) createdAt!: Date;
  @Field(() => String, { name: 'slug' }) internalSlug!: string;
  @Field(() => [String], { nullable: 'items' }) maybeTags!: (string | null)[];
  authorId!: string;

  @Field(() => Int)
  get titleLength(): number {
    return this.title.length;
  }
}

const SearchResult = createUnionType({
  name: 'SearchResult',
  types: () => [Recipe, Author] as const,
});

@InputType()
class NewRecipe {
  @Field(String) title!: string;
  @Field(() => Int, { defaultValue: 2 }) servings!: number;
  @Field(() => [String], { nullable: true }) tags?: string[];
}

@ArgsType()
class PageArgs {
  @Field(() => Int, { defaultValue: 0 }) skip!: number;
  @Field(() => Int, { defaultValue: 10 }) take!: number;
}

const make = (id: string, title: string, authorId: string): Recipe =>
  Object.assign(new Recipe(), {
    id,
    title,
    notes: null,
    tags: ['a', 'b'],
    servings: 2,
    difficulty: Difficulty.Easy,
    createdAt: new Date('2026-01-02T03:04:05.000Z'),
    internalSlug: `slug-${id}`,
    maybeTags: ['x', null],
    authorId,
  });

class RecipesService {
  readonly recipes = [make('1', 'Soup', 'a1'), make('2', 'Bread', 'a2'), make('3', 'Cake', 'a1')];
  readonly authors = new Map([
    ['a1', Object.assign(new Author(), { id: 'a1', name: 'Ada' })],
    ['a2', Object.assign(new Author(), { id: 'a2', name: 'Grace' })],
  ]);
}

@Injectable({ scope: Scope.REQUEST })
class RequestCounter {
  static built = 0;
  readonly n = ++RequestCounter.built;
}

@Resolver(() => Recipe)
class RecipeResolver {
  private readonly service = inject(RecipesService);

  @Query(() => [Recipe], { description: 'All recipes' })
  @Args(PageArgs)
  recipes(page: PageArgs): Recipe[] {
    return this.service.recipes.slice(page.skip, page.skip + page.take);
  }

  @Query(() => Recipe, { nullable: true })
  @Args('id', () => ID)
  recipe(id: string): Recipe | undefined {
    return this.service.recipes.find((r) => r.id === id);
  }

  @Query(() => Recipe)
  @Args('id', () => ID)
  recipeOrThrow(id: string): Recipe {
    const r = this.service.recipes.find((x) => x.id === id);

    if (!r) throw new NotFoundException(`Recipe ${id} not found`);

    return r;
  }

  @Query(() => [SearchResult])
  @Args('term', () => String)
  search(term: string): Array<Recipe | Author> {
    return [
      ...this.service.recipes.filter((r) => r.title.includes(term)),
      ...[...this.service.authors.values()].filter((a) => a.name.includes(term)),
    ];
  }

  @Query(() => [Node])
  nodes(): Node[] {
    return [this.service.recipes[0]!, this.service.authors.get('a1')!];
  }

  @Query(() => String, { name: 'echo', deprecationReason: 'use echo2' })
  @Args('text', { type: () => String, defaultValue: 'hi' })
  echoText(text: string): string {
    return text;
  }

  @Query(() => String)
  whoCalled(ctx: GqlExecutionContext): string {
    return `${ctx.route.path} ${ctx.info.fieldName} ${ctx.getType()}`;
  }

  @Query(() => String, { nullable: true })
  @Context()
  @Info()
  requestInfo(context: GraphQLContext, info: GraphQLResolveInfo): string | undefined {
    return `${context.http.requestId ?? 'none'} ${info.operation.operation}`;
  }

  @Mutation(() => Recipe)
  @Args('input', () => NewRecipe)
  addRecipe(input: NewRecipe): Recipe {
    const recipe = make(String(this.service.recipes.length + 1), input.title, 'a2');

    recipe.servings = input.servings;
    recipe.tags = input.tags ?? [];
    this.service.recipes.push(recipe);

    return recipe;
  }

  @ResolveField(() => Author)
  @Parent()
  author(recipe: Recipe): Author {
    return this.service.authors.get(recipe.authorId)!;
  }

  @ResolveField('title')
  @Parent()
  @Args('upper', () => Boolean, { nullable: true })
  titleOf(recipe: Recipe, upper?: boolean | null): string {
    return upper ? recipe.title.toUpperCase() : recipe.title;
  }
}

@Resolver(() => Author)
class AuthorResolver {
  private readonly service = inject(RecipesService);
  private readonly counter = inject(RequestCounter);

  @ResolveField(() => [Recipe])
  @Parent()
  recipes(author: Author): Recipe[] {
    return this.service.recipes.filter((r) => r.authorId === author.id);
  }

  @ResolveField(() => Int)
  requestNumber(): number {
    return this.counter.n;
  }
}

@Module({
  imports: [GraphQLModule.forRoot({ graphiql: true })],
  providers: [RecipesService, RecipeResolver, AuthorResolver, RequestCounter],
})
class AppModule {}

let app: Application;

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  app.use(requestId());
  await app.init();
});
afterAll(() => app.close());

describe('code-first schema', () => {
  test('prints the SDL the decorators describe', () => {
    const sdl = app.get(GraphQLSchemaHost).printSchema();

    expect(sdl).toContain('"""A recipe"""\ntype Recipe implements Node {');
    expect(sdl).toContain('interface Node {\n  id: ID!\n}');
    expect(sdl).toContain('type Author implements Node {');
    expect(sdl).toContain('"""Optional"""\n  notes: String');
    expect(sdl).toContain('tags: [String!]!');
    expect(sdl).toContain('maybeTags: [String]!');
    expect(sdl).toContain('servings: Int!');
    expect(sdl).toContain('difficulty: Difficulty!');
    expect(sdl).toContain('createdAt: DateTime!');
    expect(sdl).toContain('slug: String!');
    expect(sdl).toContain('titleLength: Int!');
    expect(sdl).toContain('author: Author!');
    expect(sdl).toContain('title(upper: Boolean): String!');
    expect(sdl).toContain('union SearchResult = Recipe | Author');
    expect(sdl).toContain(
      '"""How hard a recipe is"""\nenum Difficulty {\n  Easy\n\n  """For experts"""\n  Hard\n}',
    );
    expect(sdl).toContain(
      'input NewRecipe {\n  title: String!\n  servings: Int! = 2\n  tags: [String!]\n}',
    );
    expect(sdl).toContain('recipes(skip: Int! = 0, take: Int! = 10): [Recipe!]!');
    expect(sdl).toContain('recipe(id: ID!): Recipe\n');
    expect(sdl).toContain('echo(text: String! = "hi"): String! @deprecated(reason: "use echo2")');
    expect(sdl).toContain('type Mutation {\n  addRecipe(input: NewRecipe!): Recipe!\n}');
    expect(sdl).not.toContain('authorId');
    expect(sdl).not.toContain('Subscription');
  });
});

describe('queries, mutations and field resolvers', () => {
  test('a query with args, field resolvers, getters, renamed fields and scalars', async () => {
    const { status, body } = await gql(
      app,
      `{ recipes(take: 2) { id title upper: title(upper: true) notes tags servings difficulty createdAt slug titleLength maybeTags author { name } } }`,
    );

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    expect(body.data.recipes).toEqual([
      {
        id: '1',
        title: 'Soup',
        upper: 'SOUP',
        notes: null,
        tags: ['a', 'b'],
        servings: 2,
        difficulty: 'Easy',
        createdAt: '2026-01-02T03:04:05.000Z',
        slug: 'slug-1',
        titleLength: 4,
        maybeTags: ['x', null],
        author: { name: 'Ada' },
      },
      expect.objectContaining({ id: '2', author: { name: 'Grace' } }),
    ]);
  });

  test('args defaults, variables and nullable results', async () => {
    const { body } = await gql(
      app,
      'query ($id: ID!) { recipe(id: $id) { title } none: recipe(id: "x") { title } echo }',
      { id: '3' },
    );

    expect(body.data).toEqual({ recipe: { title: 'Cake' }, none: null, echo: 'hi' });
  });

  test('unions and interfaces resolve their object type from the class', async () => {
    const { body } = await gql(
      app,
      '{ search(term: "a") { __typename ... on Recipe { title } ... on Author { name } } nodes { __typename id } }',
    );

    expect(body.errors).toBeUndefined();
    expect(body.data.search).toEqual([
      { __typename: 'Recipe', title: 'Bread' },
      { __typename: 'Recipe', title: 'Cake' },
      { __typename: 'Author', name: 'Ada' },
      { __typename: 'Author', name: 'Grace' },
    ]);
    expect(body.data.nodes).toEqual([
      { __typename: 'Recipe', id: '1' },
      { __typename: 'Author', id: 'a1' },
    ]);
  });

  test('a mutation with an input object', async () => {
    const { body } = await gql(
      app,
      'mutation { addRecipe(input: { title: "Pie", tags: ["sweet"] }) { title servings tags author { id } } }',
    );

    expect(body.data.addRecipe).toEqual({
      title: 'Pie',
      servings: 2,
      tags: ['sweet'],
      author: { id: 'a2' },
    });
  });

  test('a method without parameter decorators gets the GqlExecutionContext', async () => {
    const { body } = await gql(app, '{ whoCalled }');

    expect(body.data.whoCalled).toBe('Query.whoCalled whoCalled graphql');
  });

  test('@Context() and @Info() parameters; middleware state reaches context.http', async () => {
    const { body } = await gql(app, 'query Q { requestInfo }', undefined, {
      'x-request-id': 'req-42',
    });

    expect(body.data.requestInfo).toBe('req-42 query');
  });

  test('a request-scoped resolver gets one instance per request', async () => {
    const q = '{ nodes { ... on Author { a: requestNumber b: requestNumber } } }';
    const first = (await gql(app, q)).body.data.nodes[1];
    const second = (await gql(app, q)).body.data.nodes[1];

    expect(first.a).toBe(first.b);
    expect(second.a).toBe(first.a + 1);
  });

  test('a field resolver on a type reached through a list', async () => {
    const { body } = await gql(app, '{ nodes { ... on Author { recipes { title } } } }');

    expect(body.data.nodes[1].recipes.map((r: { title: string }) => r.title)).toEqual([
      'Soup',
      'Cake',
    ]);
  });

  test('an HttpException becomes an error with extensions.code', async () => {
    const { status, body } = await gql(app, '{ recipeOrThrow(id: "9") { id } }');

    expect(status).toBe(200);
    expect(body.data).toBeNull();
    expect(body.errors).toEqual([
      {
        message: 'Recipe 9 not found',
        locations: [{ line: 1, column: 3 }],
        path: ['recipeOrThrow'],
        extensions: { code: 'NOT_FOUND', status: 404 },
      },
    ]);
  });
});

describe('the HTTP endpoint', () => {
  test('GET runs queries from the query string', async () => {
    const res = await app.handle(
      `/graphql?query=${encodeURIComponent('query ($id: ID!) { recipe(id: $id) { title } }')}&variables=${encodeURIComponent('{"id":"2"}')}`,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(await res.json()).toEqual({ data: { recipe: { title: 'Bread' } } });
  });

  test('GET refuses mutations with 405', async () => {
    const res = await app.handle(
      `/graphql?query=${encodeURIComponent('mutation { addRecipe(input: {title: "x"}) { id } }')}`,
    );

    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  test('application/graphql-response+json: request errors are 400', async () => {
    const bad = await gql(app, '{ nope }', undefined, {
      accept: 'application/graphql-response+json',
    });

    expect(bad.status).toBe(400);
    expect(bad.body.errors![0].message).toContain('Cannot query field "nope"');
    const syntax = await gql(app, '{ recipes(', undefined, {
      accept: 'application/graphql-response+json',
    });

    expect(syntax.status).toBe(400);
    expect(syntax.body.errors![0].message).toStartWith('Syntax Error');
    const vars = await gql(
      app,
      'query ($id: ID!) { recipe(id: $id) { id } }',
      {},
      { accept: 'application/graphql-response+json' },
    );

    expect(vars.status).toBe(400);
    expect(vars.body.data).toBeUndefined();
  });

  test('application/json: request errors are 200', async () => {
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query: '{ nope }' }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
  });

  test('malformed requests', async () => {
    const post = (body: string, type = 'application/json') =>
      app.handle('/graphql', { method: 'POST', headers: { 'content-type': type }, body });

    expect((await post('{not json')).status).toBe(400);
    expect((await post('[]')).status).toBe(400);
    expect((await post('{}')).status).toBe(400);
    expect((await post(JSON.stringify({ query: '{ echo }', variables: [1] }))).status).toBe(400);
    expect((await post('query', 'text/plain')).status).toBe(415);
    expect((await app.handle('/graphql?query={echo}&variables=oops')).status).toBe(400);
    const put = await app.handle('/graphql', { method: 'PUT' });

    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toBe('GET, POST');
    expect((await app.handle('/graphql', { method: 'OPTIONS' })).status).toBe(204);
  });

  test('a browser GET without a query gets GraphiQL', async () => {
    const res = await app.handle('/graphql', { headers: { accept: 'text/html' } });

    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await res.text();

    expect(html).toContain('graphiql@6');
    expect(html).toContain('"/graphql"');
  });

  test('only the endpoint itself is mounted', async () => {
    expect((await app.handle('/graphql/other')).status).toBe(404);
    expect((await gql(app, '{ echo }', undefined, {}, '/graphql/')).body.data).toEqual({
      echo: 'hi',
    });
  });

  test('operationName picks the operation', async () => {
    const q = 'query A { echo } query B { whoCalled }';
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: q, operationName: 'B' }),
    });

    expect(((await res.json()) as { data: unknown }).data).toEqual({
      whoCalled: 'Query.whoCalled whoCalled graphql',
    });
    const none = await gql(app, q);

    expect(none.body.errors![0].message).toContain('Must provide operation name');
  });
});

describe('module options', () => {
  test('path, autoSchemaFile, sortSchema and the document cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunavel-gql-'));

    try {
      const file = join(dir, 'nested', 'schema.gql');

      @Resolver()
      class Hello {
        @Query(() => String) zeta() {
          return 'z';
        }
        @Query(() => String) alpha() {
          return 'a';
        }
      }
      @Module({
        imports: [
          GraphQLModule.forRoot({
            path: '/api/gql',
            autoSchemaFile: file,
            sortSchema: true,
            documentCacheSize: 1,
          }),
        ],
        providers: [Hello],
      })
      class M {}
      const a = await Bunavel.create(M);

      try {
        expect((await gql(a, '{ alpha zeta }', undefined, {}, '/api/gql')).body.data).toEqual({
          alpha: 'a',
          zeta: 'z',
        });
        expect((await gql(a, '{ zeta }', undefined, {}, '/api/gql')).body.data).toEqual({
          zeta: 'z',
        });
        expect((await gql(a, '{ alpha zeta }', undefined, {}, '/api/gql')).body.data).toEqual({
          alpha: 'a',
          zeta: 'z',
        });
        expect(await Bun.file(file).text()).toBe(
          'type Query {\n  alpha: String!\n  zeta: String!\n}\n',
        );
        expect((await a.handle('/graphql')).status).toBe(404);
      } finally {
        await a.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('forRootAsync and graphiql/introspection off', async () => {
    @Resolver()
    class Hello {
      @Query(() => String) hi() {
        return 'hi';
      }
    }
    class Cfg {
      readonly path = '/g';
    }
    @Module({ providers: [Cfg], exports: [Cfg] })
    class CfgModule {}
    @Module({
      imports: [
        GraphQLModule.forRootAsync({
          imports: [CfgModule],
          inject: [Cfg],
          useFactory: (c: Cfg) => ({ path: c.path, graphiql: false, introspection: false }),
        }),
      ],
      providers: [Hello],
    })
    class M {}
    const a = await Bunavel.create(M);

    try {
      expect((await gql(a, '{ hi }', undefined, {}, '/g')).body.data).toEqual({ hi: 'hi' });
      const intro = await gql(a, '{ __schema { types { name } } }', undefined, {}, '/g');

      expect(intro.body.errors![0].message).toContain('introspection');
      const page = await a.handle('/g', { headers: { accept: 'text/html' } });

      expect(page.status).toBe(400);
      expect(await page.json()).toEqual({ errors: [{ message: 'Missing query' }] });
    } finally {
      await a.close();
    }
  });
});

describe('boot errors', () => {
  const boot = async (providers: Function[], options = {}) => {
    @Module({ imports: [GraphQLModule.forRoot(options)], providers: providers as never[] })
    class M {}
    const a = await Bunavel.create(M);

    try {
      await a.init();
    } finally {
      await a.close();
    }
  };

  test('no query', async () => {
    @Resolver()
    class OnlyMutation {
      @Mutation(() => Boolean) ping() {
        return true;
      }
    }
    await expect(boot([OnlyMutation])).rejects.toThrow('the schema has no Query field');
  });

  test('a field without a type', async () => {
    @ObjectType()
    class Untyped {
      @Field() name!: string;
    }
    @Resolver()
    class R {
      @Query(() => Untyped) u() {
        return new Untyped();
      }
    }
    await expect(boot([R])).rejects.toThrow('Untyped.name: @Field() needs a type');
  });

  test('a class that is not a GraphQL type', async () => {
    class Plain {}
    @Resolver()
    class R {
      @Query(() => Plain) p() {
        return {};
      }
    }
    await expect(boot([R])).rejects.toThrow('R.p (@Query): Plain is not a GraphQL type');
  });

  test('an input type used as output, and an object as an argument', async () => {
    @InputType()
    class In {
      @Field(String) a!: string;
    }
    @ObjectType()
    class Out {
      @Field(String) a!: string;
    }
    @Resolver()
    class R1 {
      @Query(() => In) q() {
        return {};
      }
    }
    await expect(boot([R1])).rejects.toThrow('In is an @InputType, used as an output type');
    @Resolver()
    class R2 {
      @Query(() => String) @Args('x', () => Out) q() {
        return '';
      }
    }
    await expect(boot([R2])).rejects.toThrow("@Args('x'): Out is an output type");
  });

  test('two types with one name, and a field resolved twice', async () => {
    @ObjectType('Same')
    class A {
      @Field(String) a!: string;
    }
    @ObjectType('Same')
    class B {
      @Field(String) b!: string;
    }
    @Resolver()
    class R {
      @Query(() => A) a() {
        return {};
      }
      @Query(() => B) b() {
        return {};
      }
    }
    await expect(boot([R])).rejects.toThrow("Two different types are named 'Same'");
    @Resolver()
    class R2 {
      @Query(() => String) dup() {
        return '';
      }
    }
    @Resolver()
    class R3 {
      @Query(() => String, { name: 'dup' }) other() {
        return '';
      }
    }
    await expect(boot([R2, R3])).rejects.toThrow('Query.dup is resolved twice');
  });

  test('@ResolveField without @Resolver(type), or with a type name in code-first', async () => {
    @Resolver()
    class R {
      @Query(() => String) q() {
        return '';
      }
      @ResolveField(() => String) f() {
        return '';
      }
    }
    await expect(boot([R])).rejects.toThrow('@ResolveField() needs the type on the class');
    @Resolver('Thing')
    class R2 {
      @Query(() => String) q() {
        return '';
      }
      @ResolveField(() => String) f() {
        return '';
      }
    }
    await expect(boot([R2])).rejects.toThrow("@Resolver('Thing') names a type");
  });

  test('decorator misuse throws at definition', () => {
    expect(() => {
      class X {
        // @ts-expect-error: a field is not a method
        @Query(() => String) notAMethod = 1;
      }

      return X;
    }).toThrow('only methods resolve fields');
    expect(() => {
      class X {
        @Field(() => String) static s = '';
      }

      return X;
    }).toThrow('fields must be public instance members');
  });

  test('the schema host before init', async () => {
    @Resolver()
    class R {
      @Query(() => String) q() {
        return '';
      }
    }
    @Module({ imports: [GraphQLModule.forRoot()], providers: [R] })
    class M {}
    const a = await Bunavel.create(M);

    try {
      expect(() => a.get(GraphQLSchemaHost).schema).toThrow(
        'call app.init(), listen() or handle() first',
      );
    } finally {
      await a.close();
    }
  });
});
