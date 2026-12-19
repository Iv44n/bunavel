// Where credentials may come from: connectionParams never mask the upgrade request's headers,
// the query token is only read where the framework serves a WebSocket upgrade, readCookie()
// falls back to connectionParams.cookie, and a gateway message reads the upgrade's cookies.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  UseGuards,
  type Application,
  type Ctx,
} from 'bunavel';
import { AuthGuard, AuthModule, Public, readHeader } from 'bunavel/auth';
import { GqlExecutionContext, GraphQLModule, Query, Resolver } from 'bunavel/graphql';
import { connectWs } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsContext } from 'bunavel/ws';
import { createClient } from 'graphql-ws';
import { JwtAuthModule, USERS, idOf, tokenFor } from './fixtures/auth-transports';
import { listenLocal } from './fixtures/listen';

@Resolver()
class Me {
  @Query(() => String, { nullable: true })
  @UseGuards(AuthGuard)
  me(ctx: GqlExecutionContext) {
    return idOf(ctx.user);
  }
}

@Controller('/who')
@UseGuards(AuthGuard)
@Public()
class Who {
  @Get('/')
  get(ctx: Ctx<'/'>) {
    return { id: idOf(ctx.user) };
  }

  @Post('/')
  post(ctx: Ctx<'/'>) {
    return { id: idOf(ctx.user) };
  }
}

@WebSocketGateway('/cookies', { origin: '*' })
class Cookies {
  @SubscribeMessage('read')
  read(ctx: WsContext) {
    return ctx.cookies.get(String(ctx.data));
  }
}

let app: Application;
let base: URL;

beforeAll(async () => {
  @Module({
    imports: [JwtAuthModule, GraphQLModule.forRoot({ subscriptions: {} })],
    controllers: [Who],
    providers: [Me, Cookies],
  })
  class App {}
  app = await Bunavel.create(App);
  base = (await listenLocal(app)).url;
});

afterAll(() => app.close());

/** A WebSocket that sends `headers` on its upgrade, as a proxy in front would add them. */
function socketWith(headers: Record<string, string>) {
  return class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, { protocols, headers } as unknown as string[]);
    }
  };
}

async function ask(
  query: string,
  connectionParams: Record<string, string> | undefined,
  options: { headers?: Record<string, string>; app?: URL; path?: string } = {},
) {
  const url = new URL(options.path ?? '/graphql', options.app ?? base);
  const client = createClient({
    url: url.href.replace('http:', 'ws:'),
    webSocketImpl: options.headers ? socketWith(options.headers) : WebSocket,
    connectionParams,
    retryAttempts: 0,
  });

  try {
    for await (const r of client.iterate({ query })) return r;
  } finally {
    await client.dispose();
  }
}

describe('connectionParams fill in, never override', () => {
  test("a header the upgrade request carries wins over the client's connectionParams", async () => {
    @Resolver()
    class Proxied {
      @Query(() => String, { nullable: true })
      @UseGuards(AuthGuard)
      who(ctx: GqlExecutionContext) {
        return idOf(ctx.user);
      }
    }
    // Trusts x-user-id, as an app behind an authenticating proxy that sets it would.
    @Module({
      imports: [
        AuthModule.forRoot({
          authenticate: (ctx) => {
            const id = readHeader(ctx, 'x-user-id');

            return id === 'ada' || id === 'bob' ? USERS[id] : null;
          },
        }),
        GraphQLModule.forRoot({ subscriptions: {} }),
      ],
      providers: [Proxied],
    })
    class ProxiedApp {}
    const proxied = await Bunavel.create(ProxiedApp);
    const url = (await listenLocal(proxied)).url;

    try {
      const masked = await ask(
        '{ who }',
        { 'X-User-Id': 'ada' },
        { headers: { 'x-user-id': 'bob' }, app: url },
      );

      expect(masked?.data).toEqual({ who: 'bob' });
      // A proxy that strips the header for anonymous users: the entry doesn't stand in for it.
      const stripped = await ask('{ who }', { 'X-User-Id': 'ada' }, { app: url });

      expect(stripped?.data).toEqual({ who: null });
      expect(stripped?.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
    } finally {
      await proxied.close();
    }
  });

  test('the bearer header of the upgrade wins over connectionParams.authorization', async () => {
    const result = await ask(
      '{ me }',
      { authorization: `Bearer ${await tokenFor('ada')}` },
      { headers: { authorization: `Bearer ${await tokenFor('bob')}` } },
    );

    expect(result?.data).toEqual({ me: 'bob' });
  });

  test('readCookie() falls back to connectionParams.cookie', async () => {
    const result = await ask('{ me }', { Cookie: `token=${await tokenFor('bob')}` });

    expect(result?.data).toEqual({ me: 'bob' });
  });
});

describe('the query token is only read on upgrades the framework serves', () => {
  const forged = {
    upgrade: 'websocket',
    connection: 'Upgrade',
    'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'sec-websocket-version': '13',
  };

  test('a GET or POST to a route, with Upgrade: websocket, stays anonymous', async () => {
    const url = `/who?access_token=${await tokenFor('ada')}`;
    const get = await app.handle(url, { headers: forged });
    const post = await app.handle(url, { method: 'POST', headers: forged });

    expect(await get.json()).toEqual({ id: null });
    expect(await post.json()).toEqual({ id: null });
  });

  test('so does a GraphQL request over HTTP', async () => {
    const res = await app.handle(`/graphql?access_token=${await tokenFor('ada')}`, {
      method: 'POST',
      headers: { ...forged, 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ me }' }),
    });
    const body = (await res.json()) as { errors?: { extensions?: { code?: string } }[] };

    expect(body.errors?.[0]?.extensions?.code).toBe('UNAUTHENTICATED');
  });

  test('a graphql-ws operation reads it from its upgrade request', async () => {
    const result = await ask('{ me }', undefined, {
      path: `/graphql?access_token=${await tokenFor('ada')}`,
    });

    expect(result?.data).toEqual({ me: 'ada' });
  });
});

describe('WsContext.cookies', () => {
  test("a message reads the upgrade request's cookies, percent-decoded", async () => {
    const socket = await connectWs(new URL('/cookies', base), {
      headers: { cookie: 'theme=dark; note=a%20b' },
    });

    try {
      expect(await socket.request('read', 'theme')).toBe('dark');
      expect(await socket.request('read', 'note')).toBe('a b');
      expect(await socket.request('read', 'missing')).toBeNull();
    } finally {
      await socket.close();
    }
  });
});
