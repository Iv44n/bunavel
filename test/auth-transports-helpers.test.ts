// readHeader() and readCookie(): one custom authenticator for HTTP routes, gateway messages
// and microservice messages; Better Auth over graphql-ws connectionParams; and what a refused
// token looks like on a gateway message.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, UseGuards, type Application, type Ctx } from 'bunavel';
import { AuthGuard, AuthModule, readCookie, readHeader } from 'bunavel/auth';
import { HasPermission } from 'bunavel/auth/better-auth';
import { GqlExecutionContext, GraphQLModule, Query, Resolver } from 'bunavel/graphql';
import { MessagePattern, RpcException, type RpcContext } from 'bunavel/microservices';
import { connectWs, WsTestError } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsContext } from 'bunavel/ws';
import { createClient } from 'graphql-ws';
import { FakeBetterAuthModule, JwtAuthModule, USERS, idOf } from './fixtures/auth-transports';
import { listenLocal } from './fixtures/listen';
import { closeAll, inProcessClient, startInProcess } from './fixtures/microservices-helpers';

/** API keys, from the `x-api-key` header or the `key` cookie. */
const KEYS: Record<string, (typeof USERS)['ada' | 'bob']> = { k1: USERS.ada, k2: USERS.bob };

@Module({
  imports: [
    AuthModule.forRoot({
      authenticate: (ctx) => KEYS[readHeader(ctx, 'x-api-key') ?? readCookie(ctx, 'key') ?? ''],
    }),
  ],
})
class ApiKeyAuth {}

@Controller('/me')
@UseGuards(AuthGuard)
class Me {
  @Get('/')
  me(ctx: Ctx<'/'>) {
    return { id: idOf(ctx.user) };
  }

  @MessagePattern('me')
  rpc(_data: unknown, _transport: unknown, ctx: RpcContext) {
    return idOf(ctx.user);
  }
}

@WebSocketGateway('/socket', { origin: '*' })
class MeGateway {
  @UseGuards(AuthGuard)
  @SubscribeMessage('me')
  me(ctx: WsContext) {
    return idOf(ctx.user);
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

let app: Application;
let url: URL;

beforeAll(async () => {
  @Module({ imports: [ApiKeyAuth], controllers: [Me], providers: [MeGateway] })
  class HttpApp {}
  app = await Bunavel.create(HttpApp);
  url = (await listenLocal(app)).url;
});

afterAll(async () => {
  await closeAll();
  await app.close();
});

describe('a custom authenticator with readHeader() and readCookie()', () => {
  test('HTTP routes', async () => {
    const byHeader = await app.handle('/me', { headers: { 'x-api-key': 'k1' } });
    const byCookie = await app.handle('/me', { headers: { cookie: 'key=k2' } });

    expect(await byHeader.json()).toEqual({ id: 'ada' });
    expect(await byCookie.json()).toEqual({ id: 'bob' });
    expect((await app.handle('/me')).status).toBe(401);
  });

  test("gateway messages: the upgrade request's header or cookie", async () => {
    const byHeader = await connectWs(new URL('/socket', url), { headers: { 'x-api-key': 'k1' } });
    const byCookie = await connectWs(new URL('/socket', url), { headers: { cookie: 'key=k2' } });

    expect(await byHeader.request('me')).toBe('ada');
    expect(await byCookie.request('me')).toBe('bob');
    await byHeader.close();
    await byCookie.close();
  });

  test("microservice messages: the message's headers", async () => {
    const { bus } = await startInProcess(App);
    const client = inProcessClient(bus);
    const refused = await client.send('me', null).catch((e: unknown) => e);

    expect(await client.send('me', null, { headers: { 'x-api-key': 'k1' } })).toBe('ada');
    expect(await client.send('me', null, { headers: { cookie: 'key=k2' } })).toBe('bob');
    expect((refused as RpcException).getError()).toEqual({
      status: 'error',
      statusCode: 401,
      message: 'Unauthorized',
    });
  });
});

/** The same module, served as a microservice. */
@Module({ imports: [ApiKeyAuth], controllers: [Me] })
class App {}

describe('Better Auth over graphql-ws', () => {
  test('connectionParams carry the session for @HasPermission', async () => {
    @Module({
      imports: [FakeBetterAuthModule, GraphQLModule.forRoot({ subscriptions: {} })],
      providers: [Projects],
    })
    class Gql {}
    const gqlApp = await Bunavel.create(Gql);
    const server = await listenLocal(gqlApp);

    const ask = async (connectionParams: Record<string, string>) => {
      const client = createClient({
        url: `ws://${server.hostname}:${server.port}/graphql`,
        webSocketImpl: WebSocket,
        connectionParams,
        retryAttempts: 0,
      });

      try {
        for await (const r of client.iterate({ query: '{ remove }' })) return r;
      } finally {
        await client.dispose();
      }
    };

    try {
      expect((await ask({ authorization: 'Bearer ada' }))?.data).toEqual({
        remove: 'removed by ada',
      });
      expect((await ask({ cookie: 'session=ada' }))?.data).toEqual({ remove: 'removed by ada' });
      expect((await ask({ authorization: 'Bearer bob' }))?.errors?.[0]?.extensions?.code).toBe(
        'FORBIDDEN',
      );
    } finally {
      await gqlApp.close();
    }
  });
});

describe('a refused token on a gateway message', () => {
  test("the exception frame carries the 401's body fields", async () => {
    @WebSocketGateway('/open', { origin: '*' })
    class Open {
      @UseGuards(AuthGuard)
      @SubscribeMessage('me')
      me(ctx: WsContext) {
        return idOf(ctx.user);
      }
    }
    @Module({ imports: [JwtAuthModule], providers: [Open] })
    class Jwt {}
    const jwtApp = await Bunavel.create(Jwt);
    const base = (await listenLocal(jwtApp)).url;
    const socket = await connectWs(new URL('/open', base), {
      headers: { authorization: 'Bearer not.a.jwt' },
    });

    try {
      const error = await socket.request('me').catch((e: unknown) => e);

      expect((error as WsTestError).payload).toMatchObject({
        status: 'error',
        statusCode: 401,
        error: 'invalid_token',
      });
    } finally {
      await socket.close();
      await jwtApp.close();
    }
  });
});
