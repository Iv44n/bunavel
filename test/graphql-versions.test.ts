// What must hold on graphql 16 and 17 alike: run on 17 by `bun test`, on 16 by
// `bun run test:graphql16` (which sets BUNAVEL_TEST_GRAPHQL).
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { BadRequestException, Bunavel, Module, type Application } from 'bunavel';
import {
  Args,
  Field,
  GraphQLModule,
  GraphQLError,
  GraphQLScalarType,
  InputType,
  Int,
  Kind,
  Mutation,
  Query,
  registerEnumType,
  Resolver,
} from 'bunavel/graphql';
import { version, type ValidationRule } from 'graphql';
import { createClient } from 'graphql-ws';
import { versionProblem } from '../packages/graphql/src/utils/graphql-compat';
import { gql } from './fixtures/graphql';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

// Bad input is a plain error; an HttpException answers as it would on a field.
const checkEmail = (v: unknown): string => {
  if (v === 'http@refused') throw new BadRequestException('not on the list');

  if (typeof v !== 'string' || !v.includes('@')) throw new TypeError('Not an email address');

  return v;
};

const Email = new GraphQLScalarType({
  name: 'Email',
  serialize: (v) => String(v),
  parseValue: checkEmail,
  parseLiteral: (ast) => checkEmail(ast.kind === Kind.STRING ? ast.value : undefined),
});
const Wrapped = new GraphQLScalarType({
  name: 'Wrapped',
  serialize: (v) => String(v),
  parseValue: () => {
    throw new GraphQLError('public message', { originalError: new Error('db secret') });
  },
});

enum Color {
  RED = 'RED',
}
registerEnumType(Color, { name: 'Color' });

@InputType()
class Inner {
  @Field(() => Int) n!: number;
}

@InputType()
class Outer {
  @Field(() => Inner) inner!: Inner;
}

const log: string[] = [];

let entered = () => {};

let release = () => {};

@Resolver()
class R {
  @Query(() => String)
  @Args('x', () => Int)
  int(x: number) {
    return String(x);
  }

  @Query(() => String)
  @Args('o', () => Outer)
  outer(o: Outer) {
    return JSON.stringify(o);
  }

  @Query(() => String)
  @Args('c', () => Color)
  color(c: Color) {
    return c;
  }

  @Query(() => String)
  @Args('e', () => Email)
  mail(e: string) {
    return e;
  }

  @Query(() => String)
  @Args('w', () => Wrapped)
  wrapped(w: string) {
    return w;
  }

  @Query(() => String)
  async slow() {
    entered();
    await new Promise<void>((resolve) => (release = resolve));

    return 'late';
  }

  @Mutation(() => String)
  async first() {
    entered();
    await new Promise<void>((resolve) => (release = resolve));
    log.push('first');

    return 'first';
  }

  @Mutation(() => String)
  second() {
    log.push('second');

    return 'second';
  }
}

// A validation rule of the app's own, whose message happens to look like graphql-js' own.
const OWN_MESSAGE = 'Variable "$x" got invalid value 1; cannot represent this value: kept';
const ownRule: ValidationRule = (ctx) => ({
  Field(node) {
    if (node.alias?.value === 'flagged') ctx.reportError(new GraphQLError(OWN_MESSAGE));
  },
});

async function create() {
  // WebSocket on without a Subscription type, for the queries and mutations over it.
  @Module({
    imports: [GraphQLModule.forRoot({ subscriptions: {}, validationRules: [ownRule] })],
    providers: [R],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  const reported = mock((_error: unknown) => {});

  app.onUnhandledError = reported;

  return { app, reported };
}

test('the graphql under test is the one the run asked for', () => {
  expect(version.split('.')[0]).toBe(process.env.BUNAVEL_TEST_GRAPHQL ?? '17');
});

test('graphql 16 below 16.8.1 warns; outside 16 and 17 is fatal', () => {
  expect(versionProblem({ major: 16, minor: 8, patch: 1 })).toBeUndefined();
  expect(versionProblem({ major: 17, minor: 0, patch: 0 })).toBeUndefined();
  expect(versionProblem({ major: 16, minor: 8, patch: 0 })).toMatchObject({ fatal: false });
  expect(versionProblem({ major: 16, minor: 7, patch: 9 })?.message).toContain('CVE-2023-26144');
  expect(versionProblem({ major: 15, minor: 10, patch: 1 })).toMatchObject({ fatal: true });
});

describe('variable errors', () => {
  test('never quote the value, and keep the path into it', async () => {
    const { app } = await create();
    const secret = `secret-${'A'.repeat(300)}`;
    const errors = async (query: string, variables: Record<string, unknown>) =>
      (await gql(app, query, variables)).body.errors!.map((e: { message: string }) => e.message);
    const sent = [
      ...(await errors('query ($x: Int!) { int(x: $x) }', { x: secret })),
      ...(await errors('query ($o: Outer!) { outer(o: $o) }', { o: { inner: { n: secret } } })),
      ...(await errors('query ($o: Outer!) { outer(o: $o) }', {
        o: { inner: { n: 1 }, extra: secret },
      })),
      ...(await errors('query ($c: Color!) { color(c: $c) }', { c: secret })),
    ];

    expect(sent).toHaveLength(4);

    for (const message of sent) {
      expect(message).not.toContain('secret');
      expect(message).toStartWith('Variable "$');
    }

    expect(sent[0]).toContain('Int cannot represent non-integer value');
    // 16: at "o.inner.n"; 17: at .inner.n
    expect(sent[1]).toMatch(/at "?o?\.inner\.n"?/);
    expect(sent[2]).toContain('"extra"');
    expect(sent[3]).toContain('"Color" enum');
  });

  test("a scalar's bad input keeps graphql-js' message, unreported, by variable or literal", async () => {
    const { app, reported } = await create();
    const byVariable = (await gql(app, 'query ($e: Email!) { mail(e: $e) }', { e: 'nope' })).body;
    const byLiteral = (await gql(app, '{ mail(e: "nope") }')).body;

    for (const body of [byVariable, byLiteral])
      expect(body.errors![0].message).toContain('Not an email address');

    expect(byVariable.errors![0].message).toStartWith('Variable "$e"');
    const wrapped = (await gql(app, 'query ($w: Wrapped!) { wrapped(w: $w) }', { w: 'x' })).body;

    expect(wrapped.errors![0].message).toContain('public message');
    expect(JSON.stringify(wrapped)).not.toContain('db secret');
    expect(reported).not.toHaveBeenCalled();
  });

  test("an HttpException from a scalar's coercion answers as on a field", async () => {
    const { app, reported } = await create();
    const query = 'query ($e: Email!) { mail(e: $e) }';
    const refused = (await gql(app, query, { e: 'http@refused' })).body.errors![0];

    expect(refused).toMatchObject({
      message: 'not on the list',
      extensions: { code: 'BAD_REQUEST', status: 400 },
    });
    expect(reported).not.toHaveBeenCalled();
  });

  test("an app validation rule's message is sent as it is", async () => {
    const { app } = await create();
    const { body } = await gql(app, '{ flagged: mail(e: "a@b") }');

    expect(body.errors![0].message).toBe(OWN_MESSAGE);
  });
});

describe('a client that leaves', () => {
  test('stops a mutation before its next field (graphql 16 at a checkpoint)', async () => {
    const { app, reported } = await create();

    log.length = 0;
    const ready = new Promise<void>((resolve) => (entered = resolve));
    const client = new AbortController();
    const pending = app
      .handle('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'mutation { first second }' }),
        signal: client.signal,
      })
      .catch(() => undefined);

    await ready;
    client.abort();
    release();
    const res = await pending;

    await Bun.sleep(10);
    expect(log).toEqual(['first']);
    expect(res?.status ?? 499).toBe(499);
    expect(reported).not.toHaveBeenCalled();
  });

  test('over WebSocket, mid-operation, is not reported', async () => {
    const { app, reported } = await create();
    const server = await listenLocal(app);
    const ready = new Promise<void>((resolve) => (entered = resolve));
    const client = createClient({
      url: `ws://127.0.0.1:${server.port}/graphql`,
      webSocketImpl: WebSocket,
      retryAttempts: 0,
      lazy: true,
    });

    void client
      .iterate({ query: '{ slow }' })
      .next()
      .catch(() => {});
    await ready;
    client.terminate();
    await Bun.sleep(50);
    release();
    await Bun.sleep(50);
    expect(reported).not.toHaveBeenCalled();
  });
});
