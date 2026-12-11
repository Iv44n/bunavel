// Limits on hostile input, failure paths, lifecycle and overrides.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Injectable,
  Module,
  REQUEST,
  Scope,
  UnauthorizedException,
  UseFilters,
  UseGuards,
  inject,
  type Application,
  type CanActivate,
  type Context as HttpContext,
  type ExceptionFilter,
  type Middleware,
  type Next,
} from 'bunavel';
import {
  Args,
  ArgsType,
  Field,
  GraphQLModule,
  GraphQLSchemaHost,
  HideField,
  InputType,
  Int,
  IntersectionType,
  InterfaceType,
  ObjectType,
  OmitType,
  PartialType,
  PickType,
  PubSub,
  Query,
  Resolver,
  Subscription,
  defineLoader,
  type GqlExecutionContext,
  type GraphQLContext,
  type GraphQLModuleOptions,
} from 'bunavel/graphql';
import { createClient } from 'graphql-ws';
import { gql } from './fixtures/graphql';
import { listenLocal } from './fixtures/listen';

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

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(5);
  }
};

@ObjectType()
class Node_ {
  @Field(String) id!: string;
  @Field(() => Node_, { nullable: true }) child?: Node_;
}

@Resolver()
class TreeResolver {
  @Query(() => Node_)
  node(): Node_ {
    return { id: 'n', child: { id: 'c' } };
  }
}

describe('limits on hostile documents', () => {
  test('fragments that spread each other many times validate in linear time', async () => {
    const app = await create([TreeResolver], { maxDepth: 5, maxComplexity: 50 });
    // F0 spreads F1 twice, F1 spreads F2 twice...: 2^25 paths without memoization.
    const n = 25;
    const frags = Array.from({ length: n }, (_, i) =>
      i === n - 1
        ? `fragment F${i} on Node_ { id }`
        : `fragment F${i} on Node_ { ...F${i + 1} a${i}: child { ...F${i + 1} } }`,
    ).join(' ');
    const started = performance.now();
    const { body } = await gql(app, `{ node { ...F0 } } ${frags}`);

    expect(performance.now() - started).toBeLessThan(500);
    expect(body.errors![0].extensions.code).toMatch(/QUERY_TOO_(DEEP|COMPLEX)/);
  });

  test('inline fragments count, and a fragment cycle is refused without looping', async () => {
    const app = await create([TreeResolver], { maxDepth: 2 });
    const inline = await gql(app, '{ node { ... on Node_ { child { ... { child { id } } } } } }');

    expect(inline.body.errors![0].extensions.code).toBe('QUERY_TOO_DEEP');
    const cycle = await gql(
      app,
      '{ node { ...A } } fragment A on Node_ { child { ...B } } fragment B on Node_ { child { ...A } }',
    );

    expect(
      cycle.body.errors!.some((e) => /Cannot spread fragment "A" within itself/.test(e.message)),
    ).toBe(true);
  });

  test('maxTokens and maxBodySize', async () => {
    const tokensApp = await create([TreeResolver], { maxTokens: 50 });
    const many = `{ ${Array.from({ length: 30 }, (_, i) => `a${i}: node { id }`).join(' ')} }`;
    const tokens = await gql(tokensApp, many);

    // graphql 16 words it 'more that 50 tokens'.
    expect(tokens.body.errors![0].message).toMatch(/more tha[nt] 50 tokens/);
    const app = await create([TreeResolver], { maxBodySize: '1kb' });
    const big = JSON.stringify({ query: `{ node { id } } # ${'x'.repeat(2000)}` });
    const declared = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: big,
    });

    expect(declared.status).toBe(413);
    // A chunked body, with no Content-Length, is cut off at the limit too.
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(big));
        c.close();
      },
    });
    const chunked = await app.handle(
      new Request('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: stream,
      }),
    );

    expect(chunked.status).toBe(413);
  });

  test('the document cache keeps valid, small documents, evicting the oldest', async () => {
    const app = await create([TreeResolver], { documentCacheSize: 2 });

    await app.init();
    const cache = app.get(GraphQLSchemaHost).engine.documents;

    await gql(app, '{ a: node { id } }');
    await gql(app, '{ nope }');
    expect(cache.size).toBe(1);
    await gql(app, `{ b: node { id } } # ${'x'.repeat(9000)}`);
    expect(cache.size).toBe(1);
    await gql(app, '{ c: node { id } }');
    await gql(app, '{ d: node { id } }');
    expect(cache.size).toBe(2);
    // The oldest ('a') was evicted: it parses again and is cached anew.
    expect((await gql(app, '{ a: node { id } }')).body.data).toEqual({ a: { id: 'n' } });
    expect(cache.size).toBe(2);
  });

  test('a WebSocket message over maxBodySize closes the socket with 1009', async () => {
    const pubSub = new PubSub<{ t: number }>();

    @Resolver()
    class S {
      @Query(() => String) q() {
        return '';
      }
      @Subscription(() => Int) t() {
        return pubSub.subscribe('t');
      }
    }
    const app = await create([S], { maxBodySize: 512 });
    const server = await listenLocal(app);
    const ws = new WebSocket(
      `ws://${server.hostname}:${server.port}/graphql`,
      'graphql-transport-ws',
    );

    await new Promise((r) => ws.addEventListener('open', r));
    const closed = new Promise<CloseEvent>((r) => ws.addEventListener('close', r));

    ws.send('x'.repeat(1000));
    expect((await closed).code).toBe(1009);
  });
});

describe('failure paths', () => {
  test('a throwing context option is a formatted, masked request error over HTTP', async () => {
    const app = await create([TreeResolver], {
      context: ({ http }) => {
        if (http.req.headers.get('x-auth') === 'no') throw new UnauthorizedException('No session');

        throw new Error('db down');
      },
    });
    const reported = mock(() => {});

    app.onUnhandledError = reported;
    const masked = await gql(app, '{ node { id } }');

    expect(masked.status).toBe(500);
    expect(masked.body.errors).toEqual([
      { message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } },
    ]);
    expect(reported).toHaveBeenCalledTimes(1);
    const unauth = await gql(app, '{ node { id } }', undefined, { 'x-auth': 'no' });

    expect(unauth.status).toBe(401);
    expect(unauth.body.errors![0]).toEqual({
      message: 'No session',
      extensions: { code: 'UNAUTHENTICATED', status: 401 },
    });
  });

  test('a throwing context option answers the WebSocket operation with an error', async () => {
    @Resolver()
    class S {
      @Query(() => String) q() {
        return 'q';
      }
      @Subscription(() => Int) async *t() {
        yield 1;
      }
    }
    const app = await create([S], {
      context: () => {
        throw new Error('db down');
      },
    });

    app.onUnhandledError = () => {};

    const server = await listenLocal(app);
    const client = createClient({
      url: `ws://${server.hostname}:${server.port}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });

    try {
      await expect(client.iterate({ query: '{ q }' }).next()).rejects.toEqual([
        { message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } },
      ]);
    } finally {
      await client.dispose();
    }
  });

  test('a throwing onConnect refuses the connection with 4403', async () => {
    @Resolver()
    class S {
      @Query(() => String) q() {
        return 'q';
      }
    }
    const app = await create([S], {
      subscriptions: {
        onConnect: () => {
          throw new Error('bad token');
        },
      },
    });
    const server = await listenLocal(app);
    const client = createClient({
      url: `ws://${server.hostname}:${server.port}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
    });
    const error = await client
      .iterate({ query: '{ q }' })
      .next()
      .catch((e: unknown) => e);

    expect((error as CloseEvent).code).toBe(4403);
    await client.dispose();
  });

  test('an invalid schema fails boot', async () => {
    @ObjectType()
    class Empty {}
    @Resolver()
    class R {
      @Query(() => Empty) e() {
        return {};
      }
    }
    const app = await create([R]);

    await expect(app.init()).rejects.toThrow('Type Empty must define one or more fields');
  });

  test('a client that disconnects mid-query is not reported, and the abort reaches execution', async () => {
    let signal: AbortSignal | undefined;
    let execution: AbortSignal | undefined;

    @Resolver()
    class Slow {
      @Query(() => String)
      async slow(ctx: GqlExecutionContext): Promise<string> {
        signal = ctx.signal;
        // graphql 17 aborts its own execution signal too; graphql 16 has none.
        const info = ctx.info as { getAbortSignal?: () => AbortSignal | undefined };

        execution = info.getAbortSignal?.();
        await new Promise((r) => signal!.addEventListener('abort', r));

        return 'late';
      }
    }
    const app = await create([Slow]);
    const reported = mock(() => {});

    app.onUnhandledError = reported;
    const abort = new AbortController();
    const pending = app.handle(
      new Request('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ slow }' }),
        signal: abort.signal,
      }),
    );

    await until(() => signal !== undefined);
    abort.abort();
    const res = await pending;

    expect(signal!.aborted).toBe(true);

    if (execution) expect(execution.aborted).toBe(true);

    expect(res.status).toBe(499);
    expect(reported).not.toHaveBeenCalled();
  });

  test('an SSE source that fails sends a masked error, then complete', async () => {
    @Resolver()
    class S {
      @Query(() => String) q() {
        return '';
      }
      @Subscription(() => Int)
      async *broken() {
        yield 1;
        throw new Error('stream broke');
      }
    }
    const app = await create([S]);
    const reported = mock(() => {});

    app.onUnhandledError = reported;
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { broken }' }),
    });
    const text = await res.text();

    expect(text).toContain('data: {"data":{"broken":1}}');
    expect(text).toContain('{"errors":[{"message":"Internal server error"');
    expect(text.trimEnd()).toEndWith('event: complete\ndata:');
    expect(reported).toHaveBeenCalled();
  });
});

describe('scopes, lifecycle and subscriptions', () => {
  test("an SSE stream keeps the middleware's request scope until it ends", async () => {
    const events: string[] = [];

    @Injectable({ scope: Scope.REQUEST })
    class Probe {
      readonly req = inject(REQUEST);
      onRequestDestroy() {
        events.push('destroyed');
      }
    }
    class Scoped implements Middleware {
      readonly probe = inject(Probe);
      use(_ctx: HttpContext, next: Next) {
        return next();
      }
    }
    @Resolver()
    class S {
      readonly probe = inject(Probe);
      @Query(() => String) q() {
        return '';
      }
      @Subscription(() => Int)
      async *count() {
        for (let i = 0; i < 3; i++) {
          events.push(`event ${i}`);
          yield i;
        }
      }
    }
    @Module({ imports: [GraphQLModule.forRoot()], providers: [Probe, S] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    app.use(Scoped);
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { count }' }),
    });

    expect(events).not.toContain('destroyed');
    await res.text();
    await until(() => events.includes('destroyed'));
    expect(events).toEqual(['event 0', 'event 1', 'event 2', 'destroyed']);
  });

  test('a subscriber whose client left during setup is removed', async () => {
    const pubSub = new PubSub<{ t: number }>();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered = false;

    class SlowGuard implements CanActivate<GqlExecutionContext> {
      async canActivate() {
        entered = true;
        await gate;

        return true;
      }
    }
    @Resolver()
    class S {
      @Query(() => String) q() {
        return '';
      }
      @Subscription(() => Int)
      @UseGuards(SlowGuard)
      t() {
        return pubSub.subscribe('t');
      }
    }
    const app = await create([S]);

    app.onUnhandledError = () => {};

    const server = await listenLocal(app);
    const abort = new AbortController();
    const res = fetch(`http://${server.hostname}:${server.port}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { t }' }),
      signal: abort.signal,
    }).catch(() => undefined);

    await until(() => entered);
    abort.abort();
    await res;
    await Bun.sleep(20);
    release();
    await Bun.sleep(50);
    expect(pubSub.subscriberCount('t')).toBe(0);
  });

  test('each subscription event gets fresh loaders', async () => {
    const pubSub = new PubSub<{ u: { id: string } }>();
    const batches: string[][] = [];
    const names = defineLoader(async (ids: string[]) => {
      batches.push(ids);

      return ids.map((id) => `name-${id}-${batches.length}`);
    });

    @ObjectType()
    class U {
      @Field(String) id!: string;
      @Field(String)
      name(_args: unknown, context: GraphQLContext) {
        return context.loader(names).load(this.id);
      }
    }
    @Resolver()
    class S {
      @Query(() => String) q() {
        return '';
      }
      @Subscription(() => U, { resolve: (p: { id: string }) => Object.assign(new U(), p) })
      u() {
        return pubSub.subscribe('u');
      }
    }
    const app = await create([S]);
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: 'subscription { u { name } }' }),
    });
    const reader = res.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);

    await read();
    await until(() => pubSub.subscriberCount('u') === 1);
    pubSub.publish('u', { id: '1' });
    expect(await read()).toContain('name-1-1');
    pubSub.publish('u', { id: '1' });
    expect(await read()).toContain('name-1-2');
    // app.handle() has no socket to close; app.close() (afterEach) ends the stream.
    void reader.cancel();
  });

  test('enhancers used only by resolvers get onModuleInit and onApplicationBootstrap', async () => {
    const hooks: string[] = [];

    class HookedGuard implements CanActivate<GqlExecutionContext> {
      onModuleInit() {
        hooks.push('init');
      }
      onApplicationBootstrap() {
        hooks.push('bootstrap');
      }
      canActivate() {
        return true;
      }
    }
    @Resolver()
    class R {
      @Query(() => String)
      @UseGuards(HookedGuard)
      q() {
        return 'ok';
      }
    }
    const app = await create([R]);

    expect((await gql(app, '{ q }')).body.data).toEqual({ q: 'ok' });
    expect(hooks).toEqual(['init', 'bootstrap']);
  });
});

describe('enhancer order', () => {
  const order: string[] = [];
  const guard = (name: string, result: boolean | Promise<boolean>) => ({
    canActivate() {
      order.push(name);

      return result;
    },
  });

  class Boom extends Error {}
  @Catch(Boom)
  class MethodFilter implements ExceptionFilter<Boom, GqlExecutionContext> {
    catch() {
      return 'method';
    }
  }
  class ClassFilter implements ExceptionFilter<unknown, GqlExecutionContext> {
    catch() {
      return 'class';
    }
  }

  @Resolver()
  @UseGuards(guard('class', true))
  @UseFilters(ClassFilter)
  class R {
    @Query(() => String)
    @UseGuards(guard('method', true))
    @UseFilters(MethodFilter)
    both(): string {
      throw new Boom();
    }

    @Query(() => String)
    other(): string {
      throw new Boom();
    }
  }

  @Resolver()
  class Denied {
    @Query(() => String, { nullable: true })
    @UseGuards(guard('async-false', Promise.resolve(false)))
    denied(): string {
      return 'secret';
    }
  }

  test('class guards run before method guards; the method filter wins', async () => {
    const app = await create([R]);

    order.length = 0;
    expect((await gql(app, '{ both }')).body.data).toEqual({ both: 'method' });
    expect(order).toEqual(['class', 'method']);
    expect((await gql(app, '{ other }')).body.data).toEqual({ other: 'class' });
  });

  test('an async guard resolving false denies', async () => {
    const app = await create([Denied]);
    const { body } = await gql(app, '{ denied }');

    expect(body.data).toEqual({ denied: null });
    expect(body.errors![0].extensions.code).toBe('FORBIDDEN');
  });
});

describe('type helpers and overrides', () => {
  @InputType()
  class NewUser {
    @Field(String) name!: string;
    @Field(String) email!: string;
    @Field(Int) age!: number;
  }
  @InputType()
  class UpdateUser extends PartialType(NewUser) {}
  @InputType()
  class NameOnly extends PickType(NewUser, ['name']) {}
  @InputType()
  class NoEmail extends OmitType(NewUser, ['email']) {}
  @InputType()
  class Extra {
    @Field(Boolean) admin!: boolean;
  }
  @InputType()
  class Both extends IntersectionType(NameOnly, Extra) {}

  @ObjectType()
  class Account {
    @Field(String) id!: string;
    @Field(String) secret!: string;
    @Field(String, { name: 'display' }) label() {
      return `#${this.id}`;
    }
  }
  @HideField('secret')
  @ObjectType()
  class PublicAccount extends Account {}
  @ObjectType()
  class MemberHidden extends Account {
    @HideField() override secret = '';
  }

  @InterfaceType()
  abstract class Named {
    @Field(String) name!: string;
  }
  @ObjectType({ implements: () => [Named] })
  class Pet {
    @Field(String) name!: string;
  }
  // Never referenced: it joins the schema by implementing Named.
  void Pet;

  @ArgsType()
  class Page {
    @Field(Int, { defaultValue: 1 }) page!: number;
  }

  @Resolver()
  class Base {
    @Query(() => String)
    @Args('x', () => String)
    echo(x: string) {
      return `base ${x}`;
    }
  }
  @Resolver()
  class Child extends Base {
    @Query(() => String)
    @Args('x', () => String)
    @Args('y', () => String, { nullable: true })
    override echo(x: string, y?: string) {
      return `child ${x} ${y ?? ''}`.trim();
    }

    @Query(() => String)
    @Args({ name: 'u', type: () => UpdateUser })
    @Args({ type: () => Page })
    @Args('n', () => NameOnly)
    @Args('o', () => NoEmail)
    @Args('b', () => Both)
    inputs(u: UpdateUser, page: Page) {
      return `${u.name ?? '-'} ${page.page}`;
    }

    @Query(() => MemberHidden)
    member() {
      return new MemberHidden();
    }

    @Query(() => PublicAccount)
    account() {
      return Object.assign(new PublicAccount(), { id: '7', secret: 's' });
    }

    @Query(() => [Named])
    named() {
      return [{ __typename: 'Pet', name: 'Rex' }];
    }
  }

  test('a subclass resolver overriding a decorated method replaces it', async () => {
    const app = await create([Child], {
      formatError: (formatted) => ({
        ...formatted,
        extensions: { ...formatted.extensions, custom: true },
      }),
    });

    expect((await gql(app, '{ echo(x: "a", y: "b") }')).body.data).toEqual({ echo: 'child a b' });
    const sdl = app.get(GraphQLSchemaHost).printSchema();

    expect(sdl).toContain('input UpdateUser {\n  name: String\n  email: String\n  age: Int\n}');
    expect(sdl).toContain('input NameOnly {\n  name: String!\n}');
    expect(sdl).toContain('input NoEmail {\n  name: String!\n  age: Int!\n}');
    expect(sdl).toContain('input Both {\n  name: String!\n  admin: Boolean!\n}');
    expect(sdl).toContain(
      'inputs(u: UpdateUser!, page: Int! = 1, n: NameOnly!, o: NoEmail!, b: Both!): String!',
    );
    const publicAccount = sdl.slice(sdl.indexOf('type PublicAccount {'));

    expect(publicAccount).toStartWith('type PublicAccount {\n');
    expect(publicAccount.slice(0, publicAccount.indexOf('}'))).toContain('display: String!');
    expect(publicAccount.slice(0, publicAccount.indexOf('}'))).toContain('id: String!');
    expect(publicAccount.slice(0, publicAccount.indexOf('}'))).not.toContain('secret');
    expect(sdl).toContain('type Pet implements Named');
    expect(sdl).toContain('type MemberHidden {\n  display: String!\n  id: String!\n}');
    const { body } = await gql(
      app,
      '{ inputs(u: { age: 3 }, n: { name: "a" }, o: { name: "a", age: 1 }, b: { name: "a", admin: true }) account { id display } named { __typename name } }',
    );

    expect(body.data).toEqual({
      inputs: '- 1',
      account: { id: '7', display: '#7' },
      named: [{ __typename: 'Pet', name: 'Rex' }],
    });
    // formatError has the last word on every error.
    expect((await gql(app, '{ nope }')).body.errors![0].extensions.custom).toBe(true);
  });

  test('a failed loader key is not cached', async () => {
    let calls = 0;
    const def = defineLoader(async (keys: number[]) => {
      calls++;

      return keys.map(() => new Error('fail'));
    });
    const { Loader } = await import('bunavel/graphql');
    const loader = new Loader(def, {} as GraphQLContext);

    await expect(loader.load(1)).rejects.toThrow('fail');
    await expect(loader.load(1)).rejects.toThrow('fail');
    expect(calls).toBe(2);
  });
});

describe('GraphiQL', () => {
  test('off by default under NODE_ENV=production; a strict CSP otherwise', async () => {
    const previous = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      const prod = await create([TreeResolver]);
      const res = await prod.handle('/graphql', { headers: { accept: 'text/html' } });

      expect(res.headers.get('content-type')).not.toContain('text/html');
      // Introspection is off in production by default too.
      expect(
        (await gql(prod, '{ __schema { queryType { name } } }')).body.errors![0].message,
      ).toContain('introspection');
    } finally {
      process.env.NODE_ENV = previous;
    }

    const dev = await create([TreeResolver]);
    const page = await dev.handle('/graphql', { headers: { accept: 'text/html' } });
    const csp = page.headers.get('content-security-policy')!;

    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src https:\/\/esm\.sh 'sha256-[^']+' 'sha256-[^']+'/);
    expect(await page.text()).toContain('graphiql@6.1.0');
  });
});
