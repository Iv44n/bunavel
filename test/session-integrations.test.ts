import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  csrfToken,
  Get,
  Module,
  Post,
  SkipCsrf,
  UseGuards,
  type Application,
  type Ctx,
} from 'bunavel';
import { AuthGuard, AuthModule, Public } from 'bunavel/auth';
import {
  login,
  logout,
  SessionManager,
  SessionModule,
  SessionUpgradeGuard,
  session,
  sessionAuthenticator,
  upgradeSession,
} from 'bunavel/session';
import { connectWs } from 'bunavel/testing';
import { WebSocketGateway, type WsClient } from 'bunavel/ws';
import { Browser, SECRET_A } from './fixtures/session-app';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

@Controller('/c')
class CookiePages {
  @Get('/get')
  async get(ctx: Ctx<'/get'>) {
    return session(ctx).all();
  }
  @Post('/set')
  async set(ctx: Ctx<'/set'>) {
    await session<Record<string, unknown>>(ctx).assign((await ctx.readBody()) as object);

    return 'ok';
  }
  @Post('/regenerate')
  async regenerate(ctx: Ctx<'/regenerate'>) {
    await session(ctx).regenerate();

    return 'ok';
  }
  @Post('/destroy')
  async destroy(ctx: Ctx<'/destroy'>) {
    await session(ctx).destroy();

    return 'ok';
  }
}

const post = (b: Browser, path: string, body: unknown = {}) =>
  b.fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('CSRF tokens bound to the session', () => {
  const CSRF_SECRET = 'c'.repeat(32);

  @Controller('/f')
  class Forms {
    @Get('/token')
    token(ctx: Ctx<'/token'>) {
      return { token: csrfToken(ctx) };
    }
    @Post('/login')
    async login(ctx: Ctx<'/login'>) {
      await login(ctx, 'u1');

      return { token: csrfToken(ctx) };
    }
    @Post('/save')
    save() {
      return { saved: true };
    }
    @Post('/logout')
    @SkipCsrf()
    async logout(ctx: Ctx<'/logout'>) {
      await logout(ctx);

      return 'out';
    }
    @Post('/start')
    @SkipCsrf()
    async start(ctx: Ctx<'/start'>) {
      await session<{ n: number }>(ctx).set('n', 1);

      return 'ok';
    }
  }

  async function csrfApp() {
    @Module({ imports: [SessionModule.forRoot({ secret: SECRET_A })], controllers: [Forms] })
    class M {}
    const app = await Bunavel.create(M);

    app.useCsrf({
      secret: CSRF_SECRET,
      token: { sessionId: app.get(SessionManager).csrfSessionId },
    });
    apps.push(app);

    return { app, browser: new Browser(app) };
  }

  const same = { 'sec-fetch-site': 'same-origin' };

  test('a token works for its session only, and login (regenerate) rotates it', async () => {
    const { app, browser } = await csrfApp();

    await browser.fetch('/f/start', { method: 'POST', headers: same });
    const { token } = await browser.json<{ token: string }>('/f/token');
    const ok = await browser.fetch('/f/save', {
      method: 'POST',
      headers: { ...same, 'x-csrf-token': token },
    });

    expect(ok.status).toBe(200);

    // Another session can't use it, even with the CSRF cookie copied.
    const other = new Browser(app);

    await other.fetch('/f/start', { method: 'POST', headers: same });
    other.jar.set('csrf', browser.jar.get('csrf')!);
    const stolen = await other.fetch('/f/save', {
      method: 'POST',
      headers: { ...same, 'x-csrf-token': token },
    });

    expect(stolen.status).toBe(403);

    // Login regenerates: the old token dies, the one issued with the new id works.
    const { token: fresh } = await browser.json<{ token: string }>('/f/login', {
      method: 'POST',
      headers: { ...same, 'x-csrf-token': token },
    });

    expect(fresh).not.toBe(token);
    const stale = await browser.fetch('/f/save', {
      method: 'POST',
      headers: { ...same, 'x-csrf-token': token },
    });

    expect(stale.status).toBe(403);
    const after = await browser.fetch('/f/save', {
      method: 'POST',
      headers: { ...same, 'x-csrf-token': fresh },
    });

    expect(after.status).toBe(200);
  });
  test('a token bound to a destroyed session dies with it', async () => {
    const { app, browser } = await csrfApp();

    await browser.fetch('/f/start', { method: 'POST', headers: same });
    const { token } = await browser.json<{ token: string }>('/f/token');
    // A copy of the old cookies (another tab, a thief) after logout.
    const copy = new Browser(app);

    for (const [k, v] of browser.jar) copy.jar.set(k, v);

    await browser.fetch('/f/logout', { method: 'POST', headers: same });
    const res = await copy.fetch('/f/save', {
      method: 'POST',
      headers: { ...same, 'x-csrf-token': token },
    });

    expect(res.status).toBe(403);
    const cookies = new Bun.CookieMap(`sid=${copy.jar.get('sid')}`);

    expect(app.get(SessionManager).csrfSessionId({ cookies } as never)).toBeUndefined();
  });
});

describe('auth through the session', () => {
  const users: Record<string, { id: string; email: string }> = {
    u1: { id: 'u1', email: 'ada@example.com' },
  };

  @Controller('/a')
  class Account {
    @Post('/login')
    @Public()
    async signIn(ctx: Ctx<'/login'>) {
      await login(ctx, 'u1');

      return 'ok';
    }
    @Post('/logout')
    async signOut(ctx: Ctx<'/logout'>) {
      await logout(ctx);

      return 'bye';
    }
    @Get('/me')
    me(ctx: Ctx<'/me'>) {
      return ctx.user;
    }
  }

  test('login regenerates and stores the id; AuthGuard resolves it; logout destroys', async () => {
    @Module({
      imports: [
        SessionModule.forRoot({ secret: SECRET_A }),
        AuthModule.forRoot({ authenticate: sessionAuthenticator({ load: (id) => users[id] }) }),
      ],
      controllers: [Account],
    })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(AuthGuard);
    apps.push(app);
    const browser = new Browser(app);

    expect((await browser.fetch('/a/me')).status).toBe(401);
    // A planted (pre-login) cookie is replaced at login.
    await browser.fetch('/a/login', { method: 'POST' });
    const first = browser.jar.get('sid');

    expect(await browser.json('/a/me')).toEqual({ id: 'u1', email: 'ada@example.com' });
    await browser.fetch('/a/login', { method: 'POST' });
    expect(browser.jar.get('sid')).not.toBe(first);
    const before = browser.jar.get('sid')!;

    await browser.fetch('/a/logout', { method: 'POST' });
    expect((await browser.fetch('/a/me')).status).toBe(401);
    browser.jar.set('sid', before);
    expect((await browser.fetch('/a/me')).status).toBe(401);
  });
});

describe('WebSockets', () => {
  test('SessionUpgradeGuard reads the session on the upgrade', async () => {
    @WebSocketGateway('/live')
    @UseGuards(SessionUpgradeGuard)
    class Live {
      handleConnection(client: WsClient) {
        client.send('welcome', { user: upgradeSession<{ user: string }>(client)?.user ?? null });
      }
    }
    @Module({
      imports: [SessionModule.forRoot({ secret: SECRET_A })],
      controllers: [CookiePages],
      providers: [Live],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const browser = new Browser(app);

    await post(browser, '/c/set', { user: 'ada' });
    const server = await listenLocal(app);
    const ws = await connectWs(new URL('/live', server.url), {
      headers: { cookie: `sid=${browser.jar.get('sid')}` },
    });

    expect((await ws.next('welcome')).data).toEqual({ user: 'ada' });
    await ws.close();
    const anon = await connectWs(new URL('/live', server.url));

    expect((await anon.next('welcome')).data).toEqual({ user: null });
    await anon.close();
    // And from a raw request, anywhere.
    const raw = new Request('http://x/', { headers: { cookie: `sid=${browser.jar.get('sid')}` } });

    expect(await app.get(SessionManager).read(raw)).toEqual({ user: 'ada' });
  });

  test('SessionUpgradeGuard with origins refuses other origins', async () => {
    class OnlyApp extends SessionUpgradeGuard {
      protected override readonly origins = ['https://app.example.com'];
    }
    @WebSocketGateway('/only', { origin: '*' })
    @UseGuards(OnlyApp)
    class Only {
      handleConnection(client: WsClient) {
        client.send('welcome', {});
      }
    }
    @Module({ imports: [SessionModule.forRoot({ secret: SECRET_A })], providers: [Only] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const server = await listenLocal(app);
    const url = new URL('/only', server.url);
    const refused = await fetch(url, {
      headers: { origin: 'https://evil.example', upgrade: 'websocket', connection: 'upgrade' },
    });

    expect(refused.status).toBe(403);
    const ws = await connectWs(url, { headers: { origin: 'https://app.example.com' } });

    expect((await ws.next('welcome')).data).toEqual({});
    await ws.close();
  });
});
