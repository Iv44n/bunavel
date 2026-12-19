// AuthGuard, @Roles, @Can, @HasPermission and the Gate on WebSocket gateways: the connection
// authenticates on its upgrade request (a bearer header, a cookie or the `access_token` query
// parameter), and every message sees that user.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module, UseGuards, inject, type Application } from 'bunavel';
import { AuthGuard, Can, Gate, Public, Roles } from 'bunavel/auth';
import { HasPermission } from 'bunavel/auth/better-auth';
import { connectWs, WsTestError, type WsTestClient } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsContext } from 'bunavel/ws';
import { FakeBetterAuthModule, JwtAuthModule, idOf, tokenFor } from './fixtures/auth-transports';
import { listenLocal } from './fixtures/listen';

type Format = 'csv' | 'pdf';

/** Signed in on the upgrade: an anonymous upgrade is refused with a 401. */
@WebSocketGateway('/secure', { origin: '*' })
@UseGuards(AuthGuard)
class SecureGateway {
  private readonly gate = inject(Gate);

  @SubscribeMessage('me')
  me(ctx: WsContext) {
    return idOf(ctx.user);
  }

  @Roles('admin')
  @SubscribeMessage('admin')
  admin() {
    return 'admin only';
  }

  @Can('report.export', (ctx) => [(ctx as unknown as WsContext<Format>).data])
  @SubscribeMessage('export')
  export() {
    return 'exported';
  }

  @SubscribeMessage('gate')
  async check(ctx: WsContext) {
    await this.gate.authorize(ctx, 'report.export', ctx.data as Format);

    return 'allowed';
  }
}

/** Anyone may connect; some messages need a user. */
@WebSocketGateway('/open', { origin: '*' })
class OpenGateway {
  @SubscribeMessage('hello')
  hello(ctx: WsContext) {
    return `hello ${idOf(ctx.user) ?? 'stranger'}`;
  }

  @UseGuards(AuthGuard)
  @SubscribeMessage('me')
  me(ctx: WsContext) {
    return idOf(ctx.user);
  }

  @UseGuards(AuthGuard)
  @Public()
  @SubscribeMessage('maybe')
  maybe(ctx: WsContext) {
    return idOf(ctx.user);
  }
}

@WebSocketGateway('/projects', { origin: '*' })
class ProjectsGateway {
  @HasPermission({ project: ['delete'] })
  @SubscribeMessage('remove')
  remove(ctx: WsContext) {
    return `removed by ${idOf(ctx.user)}`;
  }
}

let jwtApp: Application;
let betterApp: Application;
let jwtUrl: URL;
let betterUrl: URL;
const sockets: WsTestClient[] = [];

beforeAll(async () => {
  @Module({ imports: [JwtAuthModule], providers: [SecureGateway, OpenGateway] })
  class JwtApp {}
  @Module({ imports: [FakeBetterAuthModule], providers: [ProjectsGateway] })
  class BetterApp {}

  jwtApp = await Bunavel.create(JwtApp);
  betterApp = await Bunavel.create(BetterApp);
  jwtUrl = (await listenLocal(jwtApp)).url;
  betterUrl = (await listenLocal(betterApp)).url;
});

afterAll(async () => {
  for (const s of sockets) await s.close().catch(() => {});

  await jwtApp.close();
  await betterApp.close();
});

async function open(base: URL, path: string, headers?: Record<string, string>) {
  const socket = await connectWs(new URL(path, base), { headers });

  sockets.push(socket);

  return socket;
}

/** The reply, or the exception payload. */
async function ask(socket: WsTestClient, event: string, data?: unknown): Promise<unknown> {
  try {
    return await socket.request(event, data);
  } catch (error) {
    if (error instanceof WsTestError) return { exception: error.payload };

    throw error;
  }
}

/** The upgrade's status, without a WebSocket client. */
async function upgradeStatus(path: string, headers: Record<string, string> = {}) {
  const res = await fetch(new URL(path, jwtUrl), {
    headers: {
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'sec-websocket-version': '13',
      ...headers,
    },
  });

  return { status: res.status, challenge: res.headers.get('www-authenticate') };
}

describe('gateways: authenticating the upgrade', () => {
  test('an anonymous upgrade is refused with a 401 and a Bearer challenge', async () => {
    expect(await upgradeStatus('/secure')).toEqual({ status: 401, challenge: 'Bearer' });
  });

  test('a bad token is refused with the reason', async () => {
    const { status, challenge } = await upgradeStatus('/secure', { authorization: 'Bearer x' });

    expect(status).toBe(401);
    expect(challenge).toStartWith('Bearer error="invalid_token"');
  });

  test('a bearer header signs the connection in; every message sees the user', async () => {
    const socket = await open(jwtUrl, '/secure', {
      authorization: `Bearer ${await tokenFor('ada')}`,
    });

    expect(await ask(socket, 'me')).toBe('ada');
    expect(await ask(socket, 'me')).toBe('ada');
  });

  test('so does a cookie', async () => {
    const socket = await open(jwtUrl, '/secure', { cookie: `token=${await tokenFor('bob')}` });

    expect(await ask(socket, 'me')).toBe('bob');
  });

  test('and the access_token query parameter, which browsers can send', async () => {
    const socket = await open(jwtUrl, `/secure?access_token=${await tokenFor('bob')}`);

    expect(await ask(socket, 'me')).toBe('bob');
  });

  test('the query parameter is not read on plain HTTP requests', async () => {
    const res = await jwtApp.handle(`/secure?access_token=${await tokenFor('bob')}`);

    expect(res.status).toBe(401);
  });
});

describe('gateways: authorizing messages', () => {
  test('@Roles on a message: an exception frame with the 403', async () => {
    const ada = await open(jwtUrl, '/secure', { authorization: `Bearer ${await tokenFor('ada')}` });
    const bob = await open(jwtUrl, '/secure', { authorization: `Bearer ${await tokenFor('bob')}` });

    expect(await ask(ada, 'admin')).toBe('admin only');
    expect(await ask(bob, 'admin')).toEqual({
      exception: { status: 'error', statusCode: 403, message: 'Missing role' },
    });
  });

  test('@Can on a message: the ability gets the connection user and the message data', async () => {
    const bob = await open(jwtUrl, '/secure', { authorization: `Bearer ${await tokenFor('bob')}` });

    expect(await ask(bob, 'export', 'csv')).toBe('exported');
    expect(await ask(bob, 'export', 'pdf')).toEqual({
      exception: { status: 'error', statusCode: 403, message: 'Not allowed to report.export' },
    });
  });

  test('Gate.authorize() takes the WsContext as the subject', async () => {
    const bob = await open(jwtUrl, '/secure', { authorization: `Bearer ${await tokenFor('bob')}` });

    expect(await ask(bob, 'gate', 'csv')).toBe('allowed');
    expect(await ask(bob, 'gate', 'pdf')).toMatchObject({ exception: { statusCode: 403 } });
  });

  test('AuthGuard on a message of an open gateway: 401 for an anonymous connection', async () => {
    const socket = await open(jwtUrl, '/open');

    expect(await ask(socket, 'hello')).toBe('hello stranger');
    expect(await ask(socket, 'me')).toEqual({
      exception: { status: 'error', statusCode: 401, message: 'Unauthorized' },
    });
    expect(await ask(socket, 'maybe')).toBeNull();
  });

  test("a message guard authenticates with the upgrade request's cookie or query", async () => {
    const byCookie = await open(jwtUrl, '/open', { cookie: `token=${await tokenFor('ada')}` });
    const byQuery = await open(jwtUrl, `/open?access_token=${await tokenFor('bob')}`);

    expect(await ask(byCookie, 'me')).toBe('ada');
    expect(await ask(byQuery, 'maybe')).toBe('bob');
  });

  test('@HasPermission on a message asks Better Auth with the upgrade credentials', async () => {
    const ada = await open(betterUrl, '/projects', { cookie: 'session=ada' });
    const bob = await open(betterUrl, '/projects', { authorization: 'Bearer bob' });
    const anonymous = await open(betterUrl, '/projects');

    expect(await ask(ada, 'remove')).toBe('removed by ada');
    expect(await ask(bob, 'remove')).toEqual({
      exception: { status: 'error', statusCode: 403, message: 'Missing permission' },
    });
    expect(await ask(anonymous, 'remove')).toEqual({
      exception: { status: 'error', statusCode: 401, message: 'Unauthorized' },
    });
  });
});
