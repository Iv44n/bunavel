// Guards, interceptors, filters, argument validation and error mapping on resolvers.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  ConflictException,
  Injectable,
  Module,
  REQUEST,
  Scope,
  SetMetadata,
  UnauthorizedException,
  UseFilters,
  UseGuards,
  UseInterceptors,
  inject,
  type Application,
  type CanActivate,
  type Context,
  type ExceptionFilter,
  type Interceptor,
} from 'bunavel';
import {
  Args,
  Field,
  GqlExecutionContext,
  GraphQLError,
  GraphQLModule,
  InputType,
  Int,
  Mutation,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
  type GraphQLModuleOptions,
} from 'bunavel/graphql';
import { Test } from 'bunavel/testing';
import { z } from 'zod';
import { gql } from './fixtures/graphql';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

const calls: string[] = [];
const ROLE = Symbol('role');

/** Written for HTTP routes: works on resolvers unchanged. */
class BearerGuard implements CanActivate<Context> {
  canActivate(ctx: Context) {
    const token = ctx.headers.get('authorization');

    if (token === 'Bearer bad') throw new UnauthorizedException('Bad token');

    if (token) ctx.user = { id: token.slice(7) } as never;

    ctx.state.set('seen', true);

    return true;
  }
}

class RolesGuard implements CanActivate<GqlExecutionContext> {
  canActivate(ctx: GqlExecutionContext) {
    calls.push(`roles:${ctx.route.path}:${ctx.route.method}`);
    const role = ctx.route.metadata.get(ROLE);

    return role === undefined || (ctx.user as { id?: string } | undefined)?.id === role;
  }
}

const tag = (name: string): Interceptor<GqlExecutionContext> => ({
  async intercept(_ctx, next) {
    calls.push(`${name}:in`);
    const out = await next();

    calls.push(`${name}:out`);

    return typeof out === 'string' ? `${out}+${name}` : out;
  },
});

class DomainError extends Error {}
class OutOfStock extends Error {}

@Catch(DomainError)
class DomainFilter implements ExceptionFilter<DomainError, GqlExecutionContext> {
  catch(error: DomainError, ctx: GqlExecutionContext) {
    return new GraphQLError(`domain: ${error.message}`, {
      extensions: { code: 'DOMAIN', field: ctx.info.fieldName },
    });
  }
}

class FallbackFilter implements ExceptionFilter<unknown, GqlExecutionContext> {
  catch() {
    return 'fallback value';
  }
}

@ObjectType()
class Item {
  @Field(String) name!: string;
  @Field(Int) stock!: number;
}

const NewItemSchema = z.object({
  name: z.string().trim().min(2),
  stock: z.number().int().nonnegative(),
});

@InputType()
class NewItem {
  @Field(String) name!: string;
  @Field(Int) stock!: number;
}

@Resolver(() => Item)
@UseGuards(RolesGuard)
@UseInterceptors(tag('class'))
class ItemResolver {
  @Query(() => String)
  @UseInterceptors(tag('method'))
  hello(ctx: GqlExecutionContext): string {
    calls.push('handler');

    return `hello ${(ctx.user as { id: string } | undefined)?.id ?? 'anon'} ${String(ctx.state.get('seen'))}`;
  }

  @Query(() => String, { nullable: true })
  @SetMetadata(ROLE, 'admin')
  adminOnly(): string {
    return 'secret';
  }

  @Query(() => String, { nullable: true })
  @UseFilters(DomainFilter)
  domain(): string {
    throw new DomainError('nope');
  }

  @Query(() => String)
  @UseFilters(FallbackFilter)
  recovered(): string {
    throw new Error('whatever');
  }

  @Query(() => String, { nullable: true })
  boom(): string {
    throw new Error('database password leaked');
  }

  @Query(() => String, { nullable: true })
  custom(): string {
    throw Object.assign(new Error('Payment needed'), { extensions: { code: 'PAYMENT_REQUIRED' } });
  }

  @Query(() => String, { nullable: true })
  mapped(): string {
    throw new OutOfStock('none left');
  }

  @Query(() => [Item])
  items(): Item[] {
    return [{ name: 'pen', stock: 1 }];
  }

  @Mutation(() => Item)
  @Args('input', () => NewItem, { schema: NewItemSchema })
  addItem(input: z.output<typeof NewItemSchema>): Item {
    return input;
  }

  @Mutation(() => Int)
  @Args({ schema: z.object({ a: z.number().max(10), b: z.number() }) })
  @Args('a', () => Int)
  @Args('b', () => Int)
  sum(all: { a: number; b: number }, a: number, b: number): number {
    expect(all).toEqual({ a, b });

    return a + b;
  }

  @ResolveField(() => String)
  @Parent()
  label(item: Item): string {
    calls.push('label');

    return `${item.name}:${item.stock}`;
  }
}

async function create(options: GraphQLModuleOptions = {}, providers: Function[] = [ItemResolver]) {
  @Module({ imports: [GraphQLModule.forRoot(options)], providers: providers as never[] })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return app;
}

describe('guards', () => {
  test('a global HTTP guard runs on queries and mutations; route metadata reaches class guards', async () => {
    calls.length = 0;
    const app = await create();

    app.useGlobalGuards(BearerGuard);
    const { body } = await gql(app, '{ hello }', undefined, { authorization: 'Bearer ada' });

    expect(body.data.hello).toBe('hello ada true+method+class');
    expect(calls).toEqual([
      'roles:Query.hello:QUERY',
      'class:in',
      'method:in',
      'handler',
      'method:out',
      'class:out',
    ]);
  });

  test('a refusing guard answers FORBIDDEN for that field only', async () => {
    const app = await create();

    app.useGlobalGuards(BearerGuard);
    const denied = await gql(app, '{ adminOnly hello }', undefined, {
      authorization: 'Bearer bob',
    });

    expect(denied.body.data).toEqual({ adminOnly: null, hello: 'hello bob true+method+class' });
    expect(denied.body.errors).toEqual([
      {
        message: 'Forbidden',
        locations: [{ line: 1, column: 3 }],
        path: ['adminOnly'],
        extensions: { code: 'FORBIDDEN', status: 403 },
      },
    ]);
    const allowed = await gql(app, '{ adminOnly }', undefined, { authorization: 'Bearer admin' });

    expect(allowed.body.data).toEqual({ adminOnly: 'secret+class' });
  });

  test('a guard throwing UnauthorizedException answers UNAUTHENTICATED', async () => {
    const app = await create();

    app.useGlobalGuards(BearerGuard);
    const { body } = await gql(app, '{ hello }', undefined, { authorization: 'Bearer bad' });

    expect(body.errors![0]).toMatchObject({
      message: 'Bad token',
      extensions: { code: 'UNAUTHENTICATED', status: 401 },
    });
  });

  test('global enhancers skip @ResolveField unless fieldResolverEnhancers is on', async () => {
    const counting = mock(() => true);
    const off = await create();

    off.useGlobalGuards({ canActivate: counting });
    calls.length = 0;
    await gql(off, '{ items { label } }');
    expect(counting).toHaveBeenCalledTimes(1);
    // Class-level enhancers always apply to the class's field resolvers.
    expect(calls).toEqual([
      'roles:Query.items:QUERY',
      'class:in',
      'class:out',
      'roles:Item.label:FIELD',
      'class:in',
      'label',
      'class:out',
    ]);

    counting.mockClear();
    const on = await create({ fieldResolverEnhancers: true });

    on.useGlobalGuards({ canActivate: counting });
    await gql(on, '{ items { label } }');
    expect(counting).toHaveBeenCalledTimes(2);
  });

  test('a request-scoped guard is built once per request', async () => {
    let built = 0;

    @Injectable({ scope: Scope.REQUEST })
    class PerRequest implements CanActivate {
      readonly req = inject(REQUEST);
      readonly n = ++built;
      // A global guard also guards HTTP routes, so it takes the HTTP Context type.
      canActivate(ctx: Context) {
        return GqlExecutionContext.create(ctx).http === this.req;
      }
    }
    const app = await create();

    app.useGlobalGuards(PerRequest);
    expect((await gql(app, '{ a: hello b: hello }')).body.errors).toBeUndefined();
    expect(built).toBe(1);
    await gql(app, '{ hello }');
    expect(built).toBe(2);
  });

  test('overrideGuard in a testing module', async () => {
    @Module({ imports: [GraphQLModule.forRoot()], providers: [ItemResolver] })
    class M {}
    const app = await Test.createTestingModule(M)
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => false })
      .compile();

    apps.push(app);
    const { body } = await gql(app, '{ adminOnly }');

    expect(body.errors![0].extensions.code).toBe('FORBIDDEN');
  });
});

describe('filters and errors', () => {
  test('a filter returning a GraphQLError chooses message and extensions', async () => {
    const app = await create();
    const { body } = await gql(app, '{ domain }');

    expect(body.errors![0]).toMatchObject({
      message: 'domain: nope',
      extensions: { code: 'DOMAIN', field: 'domain' },
    });
  });

  test("a filter's value becomes the field's value", async () => {
    const app = await create();

    expect((await gql(app, '{ recovered }')).body).toEqual({
      data: { recovered: 'fallback value' },
    });
  });

  test('a global filter applies to resolvers', async () => {
    const app = await create();

    app.useGlobalFilters(FallbackFilter);
    expect((await gql(app, '{ boom }')).body.data).toEqual({ boom: 'fallback value' });
  });

  test('unknown errors are masked and reported', async () => {
    const app = await create();
    const reported = mock((_e: unknown, _ctx: Context) => {});

    app.onUnhandledError = reported;
    const { body } = await gql(app, '{ boom }');

    expect(body.errors![0]).toEqual({
      message: 'Internal server error',
      locations: [{ line: 1, column: 3 }],
      path: ['boom'],
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    });
    expect(reported).toHaveBeenCalledTimes(1);
    expect((reported.mock.calls[0]![0] as Error).message).toBe('database password leaked');
  });

  test('maskErrors: false shows the message', async () => {
    const app = await create({ maskErrors: false });

    app.onUnhandledError = () => {};

    expect((await gql(app, '{ boom }')).body.errors![0].message).toBe('database password leaked');
  });

  test('an error with its own extensions.code is passed through', async () => {
    const app = await create();
    const reported = mock(() => {});

    app.onUnhandledError = reported;
    expect((await gql(app, '{ custom }')).body.errors![0]).toMatchObject({
      message: 'Payment needed',
      extensions: { code: 'PAYMENT_REQUIRED' },
    });
    expect(reported).not.toHaveBeenCalled();
  });

  test("the app's error mappers apply", async () => {
    const app = await create();

    app.mapErrors((e) => (e instanceof OutOfStock ? new ConflictException(e.message) : undefined));
    expect((await gql(app, '{ mapped }')).body.errors![0]).toMatchObject({
      message: 'none left',
      extensions: { code: 'CONFLICT', status: 409 },
    });
  });

  test('GqlExecutionContext.create', () => {
    expect(() => GqlExecutionContext.create({})).toThrow('not a GraphQL resolver context');
  });
});

describe('argument validation with a Standard Schema', () => {
  test('a valid input is parsed (trimmed) before the method runs', async () => {
    const app = await create();
    const { body } = await gql(
      app,
      'mutation { addItem(input: { name: "  pen  ", stock: 3 }) { name stock } }',
    );

    expect(body.data.addItem).toEqual({ name: 'pen', stock: 3 });
  });

  test('an invalid input answers BAD_USER_INPUT with the issues', async () => {
    const app = await create();
    const { body } = await gql(app, 'mutation ($i: NewItem!) { addItem(input: $i) { name } }', {
      i: { name: ' x ', stock: -1 },
    });

    expect(body.data).toBeNull();
    expect(body.errors![0].message).toBe('Validation failed');
    expect(body.errors![0].extensions.code).toBe('BAD_USER_INPUT');
    expect(body.errors![0].extensions.status).toBe(400);
    expect(
      body.errors![0].extensions.issues.map(
        (i: { path: string; in: string }) => `${i.in}:${i.path}`,
      ),
    ).toEqual(['args:input.name', 'args:input.stock']);
  });

  test('a schema on all arguments', async () => {
    const app = await create();

    expect((await gql(app, 'mutation { sum(a: 2, b: 3) }')).body.data).toEqual({ sum: 5 });
    const bad = await gql(app, 'mutation { sum(a: 20, b: 3) }');

    expect(bad.body.errors![0].extensions.issues[0].path).toBe('a');
  });
});
