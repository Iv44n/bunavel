// AuthGuard, @Roles, @Can, @HasPermission and the Gate on GraphQL resolvers: over HTTP the
// credentials are the request's, over graphql-ws the ConnectionInit payload's (then the
// upgrade request's). A refusal is a field error with extensions.code UNAUTHENTICATED or
// FORBIDDEN.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module, UseGuards, inject, type Application } from 'bunavel';
import { AuthGuard, Can, Gate, Roles } from 'bunavel/auth';
import { HasPermission } from 'bunavel/auth/better-auth';
import {
  Args,
  GqlExecutionContext,
  GraphQLModule,
  Int,
  PubSub,
  Query,
  Resolver,
  Subscription,
} from 'bunavel/graphql';
import { createClient, type Client } from 'graphql-ws';
import {
  FakeBetterAuthModule,
  JwtAuthModule,
  idOf,
  tokenFor,
  type Name,
} from './fixtures/auth-transports';
import { gql } from './fixtures/graphql';
import { listenLocal } from './fixtures/listen';

const pubSub = new PubSub<{ tick: number }>();

@Resolver()
class Docs {
  private readonly gate = inject(Gate);

  @Query(() => String, { nullable: true })
  @UseGuards(AuthGuard)
  me(ctx: GqlExecutionContext) {
    return idOf(ctx.user);
  }

  @Query(() => String)
  @Roles('admin')
  admin() {
    return 'admin only';
  }

  @Query(() => String)
  @Can('report.export', (ctx) => [(ctx as unknown as GqlExecutionContext).args.format as 'csv'])
  @Args('format', () => String)
  export(_format: string) {
    return 'exported';
  }

  @Query(() => String)
  async pdf(ctx: GqlExecutionContext) {
    await this.gate.authorize(ctx, 'report.export', 'pdf');

    return 'allowed';
  }

  @Subscription(() => Int)
  @UseGuards(AuthGuard)
  ticks() {
    return pubSub.subscribe('tick');
  }

  @Subscription(() => Int)
  @Roles('admin')
  adminTicks() {
    return pubSub.subscribe('tick');
  }
}

@Resolver()
class Projects {
  @Query(() => String)
  @HasPermission({ project: ['delete'] })
  remove(ctx: GqlExecutionContext) {
    return `removed by ${idOf(ctx.user)}`;
  }
}

let jwtApp: Application;
let betterApp: Application;
let wsUrl: string;
const clients: Client[] = [];

beforeAll(async () => {
  @Module({
    imports: [JwtAuthModule, GraphQLModule.forRoot({ subscriptions: {} })],
    providers: [Docs],
  })
  class JwtApp {}
  @Module({ imports: [FakeBetterAuthModule, GraphQLModule.forRoot({})], providers: [Projects] })
  class BetterApp {}

  jwtApp = await Bunavel.create(JwtApp);
  betterApp = await Bunavel.create(BetterApp);
  const server = await listenLocal(jwtApp);

  wsUrl = `ws://${server.hostname}:${server.port}/graphql`;
});

afterAll(async () => {
  for (const c of clients) await c.dispose();

  await jwtApp.close();
  await betterApp.close();
});

const bearer = async (name: Name) => ({
  authorization: `Bearer ${await tokenFor(name)}`,
});

/** The first error's code and message, or the data. */
async function run(app: Application, query: string, headers: Record<string, string> = {}) {
  const { body } = await gql(app, query, undefined, headers);
  const error = body.errors?.[0] as
    { message: string; extensions: { code: string; status: number } } | undefined;

  return error
    ? { code: error.extensions.code, status: error.extensions.status, message: error.message }
    : body.data;
}

describe('resolvers over HTTP', () => {
  test('AuthGuard: the bearer header signs the request in; without one, UNAUTHENTICATED', async () => {
    expect(await run(jwtApp, '{ me }', await bearer('ada'))).toEqual({ me: 'ada' });
    expect(await run(jwtApp, '{ me }')).toEqual({
      code: 'UNAUTHENTICATED',
      status: 401,
      message: 'Unauthorized',
    });
  });

  test('a bad token is UNAUTHENTICATED with the reason', async () => {
    const { body } = await gql(jwtApp, '{ me }', undefined, { authorization: 'Bearer x' });

    expect(body.errors?.[0]?.extensions).toMatchObject({
      code: 'UNAUTHENTICATED',
      error: 'invalid_token',
    });
  });

  test('a cookie works too', async () => {
    expect(await run(jwtApp, '{ me }', { cookie: `token=${await tokenFor('bob')}` })).toEqual({
      me: 'bob',
    });
  });

  test('@Roles: FORBIDDEN for the wrong role', async () => {
    expect(await run(jwtApp, '{ admin }', await bearer('ada'))).toEqual({ admin: 'admin only' });
    expect(await run(jwtApp, '{ admin }', await bearer('bob'))).toEqual({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Missing role',
    });
  });

  test("@Can: the ability gets the request's user and the field's arguments", async () => {
    expect(await run(jwtApp, '{ export(format: "csv") }', await bearer('bob'))).toEqual({
      export: 'exported',
    });
    expect(await run(jwtApp, '{ export(format: "pdf") }', await bearer('bob'))).toEqual({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Not allowed to report.export',
    });
  });

  test('Gate.authorize() takes the GqlExecutionContext as the subject', async () => {
    expect(await run(jwtApp, '{ pdf }', await bearer('ada'))).toEqual({ pdf: 'allowed' });
    expect(await run(jwtApp, '{ pdf }')).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(await run(jwtApp, '{ pdf }', await bearer('bob'))).toMatchObject({ code: 'FORBIDDEN' });
  });

  test('@HasPermission asks Better Auth with the request credentials, on every field', async () => {
    expect(await run(betterApp, '{ a: remove b: remove }', { cookie: 'session=ada' })).toEqual({
      a: 'removed by ada',
      b: 'removed by ada',
    });
    expect(await run(betterApp, '{ remove }', { authorization: 'Bearer bob' })).toEqual({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Missing permission',
    });
    expect(await run(betterApp, '{ remove }')).toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});

type Result = {
  data?: Record<string, unknown> | null;
  errors?: { message: string; extensions?: { code?: string } }[];
};

function wsClient(connectionParams?: Record<string, unknown>, query = '') {
  const client = createClient({
    url: `${wsUrl}${query}`,
    webSocketImpl: WebSocket,
    connectionParams,
    retryAttempts: 0,
    lazy: true,
  });

  clients.push(client);

  return client;
}

/** The first result of an operation; an Error message's errors come back as `errors`. */
async function first(client: Client, query: string): Promise<Result> {
  try {
    for await (const r of client.iterate({ query })) return r as Result;
  } catch (errors) {
    return { errors: errors as Result['errors'] };
  }

  throw new Error('no result');
}

/** Waits for one tick, publishing until the subscription is listening. */
async function oneTick(client: Client, query: string): Promise<Result> {
  const result = first(client, query);
  const timer = setInterval(() => pubSub.publish('tick', 7), 5);

  try {
    return await result;
  } finally {
    clearInterval(timer);
  }
}

describe('resolvers over graphql-ws', () => {
  test('connectionParams.authorization signs the operation in', async () => {
    const client = wsClient(await bearer('ada'));

    expect((await first(client, '{ me }')).data).toEqual({ me: 'ada' });
  });

  test('the key is matched in any case', async () => {
    const client = wsClient({ Authorization: `Bearer ${await tokenFor('bob')}` });

    expect((await first(client, '{ me }')).data).toEqual({ me: 'bob' });
  });

  test('without credentials a query is UNAUTHENTICATED', async () => {
    const result = await first(wsClient(), '{ me }');

    expect(result.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
  });

  test('the access_token query parameter of the upgrade works too', async () => {
    const client = wsClient(undefined, `?access_token=${await tokenFor('bob')}`);

    expect((await first(client, '{ me }')).data).toEqual({ me: 'bob' });
  });

  test('AuthGuard on a subscription: refused without a user, events with one', async () => {
    expect((await first(wsClient(), 'subscription { ticks }')).errors?.[0]?.extensions?.code).toBe(
      'UNAUTHENTICATED',
    );
    expect((await oneTick(wsClient(await bearer('bob')), 'subscription { ticks }')).data).toEqual({
      ticks: 7,
    });
  });

  test('@Roles on a subscription: FORBIDDEN for the wrong role', async () => {
    const bob = await first(wsClient(await bearer('bob')), 'subscription { adminTicks }');

    expect(bob.errors?.[0]?.extensions?.code).toBe('FORBIDDEN');
    expect(
      (await oneTick(wsClient(await bearer('ada')), 'subscription { adminTicks }')).data,
    ).toEqual({ adminTicks: 7 });
  });

  test('@Can and the Gate see the operation user', async () => {
    const bob = wsClient(await bearer('bob'));

    expect((await first(bob, '{ export(format: "csv") }')).data).toEqual({ export: 'exported' });
    expect((await first(bob, '{ export(format: "pdf") }')).errors?.[0]?.extensions?.code).toBe(
      'FORBIDDEN',
    );
    expect((await first(bob, '{ pdf }')).errors?.[0]?.extensions?.code).toBe('FORBIDDEN');
    expect((await first(wsClient(await bearer('ada')), '{ pdf }')).data).toEqual({
      pdf: 'allowed',
    });
  });
});
