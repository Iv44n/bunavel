// Follow-up hardening: memoized limits within bounds, WebSocket failures, DateTime input,
// mapped types, @HideField mistakes, body limits behind middleware and thenable parameters.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application, type Context as HttpContext } from 'bunavel';
import {
  Args,
  Context,
  DateTime,
  Field,
  GraphQLModule,
  GraphQLSchemaHost,
  HideField,
  InputType,
  ObjectType,
  PartialType,
  PickType,
  Query,
  Resolver,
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

@ObjectType()
class Leaf {
  @Field(String) id!: string;
}

@Resolver()
class LeafResolver {
  @Query(() => Leaf)
  leaf(): Leaf {
    return { id: 'l' };
  }

  @Query(() => DateTime)
  @Args('at', () => Date)
  at(at: Date): Date {
    return at;
  }

  @Query(() => DateTime, { nullable: true })
  badDate(): string {
    return 'secret-value-not-a-date';
  }
}

describe('limits', () => {
  test('a fan-out document within the limits validates in linear time', async () => {
    // Each fragment spreads the next twice on the same level: depth stays 2, but without
    // memoizing fragments the depth walk visits 2^24 spreads.
    const n = 24;
    const frags = Array.from({ length: n }, (_, i) =>
      i === n - 1
        ? `fragment F${i} on Leaf { id }`
        : `fragment F${i} on Leaf { ...F${i + 1} ...F${i + 1} }`,
    ).join(' ');
    const app = await create([LeafResolver], { maxDepth: 5 });
    const started = performance.now();
    const { body } = await gql(app, `{ leaf { ...F0 } } ${frags}`);

    expect(performance.now() - started).toBeLessThan(500);
    expect(body).toEqual({ data: { leaf: { id: 'l' } } });
  });
});

describe('WebSocket failures', () => {
  test('a failure while handling a message closes the socket with 4500', async () => {
    const app = await create([LeafResolver], {
      subscriptions: true, // queries over WebSocket too, with no Subscription type
      // Throws while graphql-ws sends the result: the message handler itself fails.
      formatError: () => {
        throw new Error('formatter broke');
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
      const error = await client
        .iterate({ query: '{ badDate }' })
        .next()
        .catch((e: unknown) => e);

      expect((error as CloseEvent).code).toBe(4500);
    } finally {
      await client.dispose();
    }
  });
});

describe('DateTime', () => {
  test('errors never echo the value', async () => {
    const app = await create([LeafResolver]);

    app.onUnhandledError = () => {};

    const out = await gql(app, '{ badDate }', undefined, {}, '/graphql');
    const input = await gql(app, 'query ($at: DateTime!) { at(at: $at) }', { at: 'secret-input' });
    const sent = JSON.stringify([out.body, input.body]);

    expect(sent).not.toContain('secret-value');
    expect(sent).not.toContain('secret-input');
  });

  test('only real ISO 8601 date-times with a time zone are accepted', async () => {
    const app = await create([LeafResolver]);
    const at = (value: string) => gql(app, 'query ($at: DateTime!) { at(at: $at) }', { at: value });

    for (const bad of [
      '2026-13-45T99:99Z',
      '2026-02-30T00:00:00Z',
      '2026-01-01T00:00:00',
      '2026-01-01',
      'x',
    ]) {
      expect((await at(bad)).body.errors?.[0]?.message).toContain('DateTime must be an ISO 8601');
    }

    expect((await at('2024-02-29T23:59:59.5+02:00')).body.data).toEqual({
      at: '2024-02-29T21:59:59.500Z',
    });
  });
});

describe('mapped types and @HideField', () => {
  @ObjectType()
  class Person {
    @Field(String) first!: string;
    @Field(String) last!: string;
    @Field(() => [String], { nullable: 'items' }) tags!: (string | null)[];
    @Field(String)
    get full(): string {
      return `${this.first} ${this.last}`;
    }
  }
  @ObjectType()
  class FullOnly extends PickType(Person, ['first', 'last', 'full']) {}
  @InputType()
  class Patch extends PartialType(PickType(Person, ['tags'])) {}

  @Resolver()
  class R {
    @Query(() => FullOnly)
    person(): FullOnly {
      return Object.assign(new FullOnly(), { first: 'Ada', last: 'Lovelace' });
    }
    @Query(() => String)
    @Args('p', () => Patch)
    patch(): string {
      return '';
    }
  }

  test('PickType keeps getters; PartialType keeps nullable list items', async () => {
    const app = await create([R]);

    expect((await gql(app, '{ person { full } }')).body.data).toEqual({
      person: { full: 'Ada Lovelace' },
    });
    expect(app.get(GraphQLSchemaHost).printSchema()).toContain(
      'input Patch {\n  tags: [String]\n}',
    );
  });

  test('@HideField with a name that is not an inherited field throws', () => {
    expect(() => {
      @HideField('lats')
      @ObjectType()
      class Hidden extends Person {}

      return Hidden;
    }).toThrow("@HideField('lats'): no inherited @Field named 'lats' to hide");
  });
});

describe('body limit behind middleware', () => {
  test('a declared Content-Length over maxBodySize is refused even after middleware read it', async () => {
    const app = await create([LeafResolver], { maxBodySize: '1kb' });

    app.use(async (ctx: HttpContext, next) => {
      await ctx.readBody();

      return next();
    });
    const body = JSON.stringify({ query: `{ leaf { id } } # ${'x'.repeat(2000)}` });
    const res = await app.handle('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
      body,
    });

    expect(res.status).toBe(413);
  });
});

describe('bodies with a declared length', () => {
  test('are read natively on a real server: a good one runs, a malformed one is a 400', async () => {
    const app = await create([LeafResolver], { maxBodySize: '1kb' });
    const server = await listenLocal(app);
    const send = (body: string) =>
      fetch(`http://${server.hostname}:${server.port}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    const ok = await send(JSON.stringify({ query: '{ leaf { id } }' }));

    expect(await ok.json()).toEqual({ data: { leaf: { id: 'l' } } });
    const bad = await send('{"query":');

    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ errors: [{ message: 'Malformed request body' }] });
    const big = await send(JSON.stringify({ query: `{ leaf { id } } # ${'x'.repeat(2000)}` }));

    expect(big.status).toBe(413);
  });

  test('a body longer than it declares, built in process, still meets maxBodySize', async () => {
    const app = await create([LeafResolver], { maxBodySize: '1kb' });
    const big = JSON.stringify({ query: `{ leaf { id } } # ${'x'.repeat(5000)}` });

    for (const body of [big, new Response(big).body]) {
      const res = await app.handle('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': '5' },
        body,
        duplex: 'half',
      } as RequestInit);

      expect(res.status).toBe(413);
    }
  });
});

describe('thenable parameters', () => {
  /** A thenable that isn't a native promise, as lazy query builders return. */
  const lazy = <T>(value: T): PromiseLike<T> => ({
    // oxlint-disable-next-line unicorn/no-thenable -- deliberately a non-native thenable
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  });

  @Resolver()
  class Me {
    @Query(() => String)
    @Context('user')
    me(user: string): string {
      return `user is ${typeof user === 'string' ? user : 'a thenable'}`;
    }
  }

  test('a context value that is any thenable is awaited before the method runs', async () => {
    const app = await create([Me], { context: () => ({ user: lazy('ada') }) });
    const { body } = await gql(app, '{ me }');

    expect(body).toEqual({ data: { me: 'user is ada' } });
  });
});
