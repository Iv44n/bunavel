import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Module,
  Post,
  UnauthorizedException,
  UseGuards,
  inject,
  type Application,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';
import { z } from 'zod';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsServer,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type WsClient,
  type WsCtx,
} from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const USER = Symbol('user');

class TokenGuard implements CanActivate {
  // Async on purpose: proves upgrades still work after an awaited guard.
  async canActivate(ctx: Context) {
    await Bun.sleep(1);
    const token = new URL(ctx.req.url).searchParams.get('token');

    if (!token) throw new UnauthorizedException('Missing token');

    ctx.state.set(USER, token);

    return true;
  }
}

const Join = z.object({ room: z.string().min(1) });
const Say = z.object({ room: z.string(), text: z.string().max(200) });

class Presence {
  readonly online = new Set<string>();
}

@WebSocketGateway('/chat')
@UseGuards(TokenGuard)
class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly presence = inject(Presence);

  handleConnection(client: WsClient) {
    this.presence.online.add(client.state.get(USER) as string);
  }

  handleDisconnect(client: WsClient) {
    this.presence.online.delete(client.state.get(USER) as string);
  }

  @SubscribeMessage('join', Join)
  join(ctx: WsCtx<typeof Join>) {
    ctx.client.join(`room:${ctx.data.room}`);

    return { joined: ctx.data.room, as: ctx.client.state.get(USER) };
  }

  @SubscribeMessage('say', Say)
  say(ctx: WsCtx<typeof Say>) {
    ctx.client.broadcast(`room:${ctx.data.room}`, 'said', {
      from: ctx.client.state.get(USER),
      text: ctx.data.text,
    });
  }

  @SubscribeMessage('boom')
  boom() {
    throw new Error('kaboom');
  }
}

@Controller('/announce')
class AnnounceController {
  private readonly ws = inject(WsServer);

  @Post('/:room')
  announce(ctx: Ctx<'/:room'>) {
    return {
      delivered: this.ws.to(`room:${ctx.params.room}`, 'announcement', { text: 'hello room' }),
    };
  }
}

@Module({ providers: [Presence, ChatGateway], controllers: [AnnounceController] })
class AppModule {}

let app: Application;
let base: URL;

type Msg = { event: string; data: unknown };

function connect(token?: string): Promise<{ ws: WebSocket; next: () => Promise<Msg> }> {
  return new Promise((resolve, reject) => {
    const url = new URL('/chat', base);

    url.protocol = 'ws:';

    if (token) url.searchParams.set('token', token);

    const ws = new WebSocket(url);
    const queue: Msg[] = [];
    const waiters: Array<(m: Msg) => void> = [];

    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Msg;
      const w = waiters.shift();

      if (w) w(m);
      else queue.push(m);
    };

    const next = () =>
      new Promise<Msg>((r) => (queue.length ? r(queue.shift()!) : waiters.push(r)));

    ws.onopen = () => resolve({ ws, next });
    ws.onerror = () => reject(new Error('connection failed'));
  });
}

const send = (ws: WebSocket, event: string, data?: unknown) =>
  ws.send(JSON.stringify({ event, data }));

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  base = (await listenLocal(app, { reusePort: false })).url;
});
afterAll(() => app.close());

describe('WebSocket gateways', () => {
  test('guard rejects the upgrade with a normal HTTP error', async () => {
    const res = await fetch(new URL('/chat', base), {
      headers: {
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'sec-websocket-version': '13',
      },
    });

    expect(res.status).toBe(401);
    await expect(connect()).rejects.toThrow();
  });

  test('plain GET without upgrade headers → 426', async () => {
    const res = await fetch(new URL('/chat?token=x', base));

    expect(res.status).toBe(426);
  });

  test('guard state reaches the connection; validated message gets a typed reply', async () => {
    const { ws, next } = await connect('ada');

    send(ws, 'join', { room: 'general' });
    expect(await next()).toEqual({ event: 'join', data: { joined: 'general', as: 'ada' } });
    expect(app.get(Presence).online.has('ada')).toBe(true);
    ws.close();
  });

  test('invalid data → exception event with issues', async () => {
    const { ws, next } = await connect('bob');

    send(ws, 'join', { room: '' });
    const m = await next();

    expect(m.event).toBe('exception');
    expect(m.data).toMatchObject({
      status: 'error',
      message: 'Validation failed',
      issues: [{ path: 'room' }],
    });
    ws.close();
  });

  test('unknown event, malformed JSON and thrown errors become exception events', async () => {
    const { ws, next } = await connect('eve');

    send(ws, 'nope');
    expect(await next()).toMatchObject({
      event: 'exception',
      data: { message: 'Unknown event "nope"' },
    });
    ws.send('not json');
    expect((await next()).event).toBe('exception');
    const original = console.error;

    console.error = () => {};

    send(ws, 'boom');
    expect(await next()).toMatchObject({
      event: 'exception',
      data: { message: 'Internal server error' },
    });
    console.error = original;
    ws.close();
  });

  test('rooms: broadcast excludes the sender; WsServer publishes from an HTTP route', async () => {
    const a = await connect('a');
    const b = await connect('b');

    send(a.ws, 'join', { room: 'r1' });
    send(b.ws, 'join', { room: 'r1' });
    await a.next();
    await b.next();

    send(a.ws, 'say', { room: 'r1', text: 'hi' });
    expect(await b.next()).toEqual({ event: 'said', data: { from: 'a', text: 'hi' } });

    const res = await fetch(new URL('/announce/r1', base), { method: 'POST' });
    // Bun's publish status: the bytes sent to the room.
    const payload = JSON.stringify({ event: 'announcement', data: { text: 'hello room' } });

    expect(await res.json()).toEqual({ delivered: payload.length });
    expect(await a.next()).toEqual({ event: 'announcement', data: { text: 'hello room' } });
    expect(await b.next()).toEqual({ event: 'announcement', data: { text: 'hello room' } });
    a.ws.close();
    b.ws.close();
  });

  test('handleDisconnect runs on close', async () => {
    const { ws } = await connect('temp');

    expect(app.get(Presence).online.has('temp')).toBe(true);
    ws.close();

    for (let i = 0; i < 50 && app.get(Presence).online.has('temp'); i++) await Bun.sleep(5);

    expect(app.get(Presence).online.has('temp')).toBe(false);
  });

  test('gateway route appears in the route list', () => {
    expect(app.routeList()).toContainEqual({
      method: 'GET',
      path: '/chat',
      controller: 'ChatGateway',
      handler: 'websocket',
    });
  });
});

// Compile-time: a handler whose ctx type doesn't match the schema must not compile.
class TypeChecks {
  // @ts-expect-error — schema is Join but handler expects Say
  @SubscribeMessage('x', Join)
  wrong(ctx: WsCtx<typeof Say>) {
    return ctx.data.text;
  }
}
void TypeChecks;
