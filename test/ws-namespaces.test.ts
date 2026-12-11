import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import { connectWs, type WsTestClient } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, WsServer, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

@WebSocketGateway('/chat', { origin: '*' })
class ChatGateway {
  @SubscribeMessage('join')
  join(ctx: WsCtx) {
    ctx.client.join(ctx.data as string);

    return ctx.client.isIn(ctx.data as string);
  }

  @SubscribeMessage('say')
  say(ctx: WsCtx) {
    return ctx.client.broadcast('lobby', 'said', ctx.data);
  }

  @SubscribeMessage('shout')
  shout(ctx: WsCtx) {
    return ctx.namespace.to('lobby').emit('shouted', ctx.data);
  }
}

@WebSocketGateway('/game', { origin: '*' })
class GameGateway {
  @SubscribeMessage('join')
  join(ctx: WsCtx) {
    ctx.client.join(ctx.data as string);

    return true;
  }
}

@Module({ providers: [ChatGateway, GameGateway] })
class AppModule {}

let app: Application;
let base: URL;

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  base = (await listenLocal(app)).url;
});
afterAll(() => app.close());

async function joined(path: string, room: string): Promise<WsTestClient> {
  const ws = await connectWs(new URL(path, base));

  expect(await ws.request('join', room)).toBe(true);

  return ws;
}

describe('namespaces', () => {
  test('gateways on different paths have separate rooms', async () => {
    const chatA = await joined('/chat', 'lobby');
    const chatB = await joined('/chat', 'lobby');
    const game = await joined('/game', 'lobby');
    const server = app.get(WsServer);

    expect(server.of('/chat').subscriberCount('lobby')).toBe(2);
    expect(server.of('/game').subscriberCount('lobby')).toBe(1);
    expect(server.subscriberCount('lobby')).toBe(3);

    // A client's broadcast and a namespace emit stay in their gateway's room.
    expect(await chatA.request('say', 'hi')).toBeGreaterThan(0);
    expect((await chatB.next('said')).data).toBe('hi');
    expect(await chatA.request('shout', 'HI')).toBeGreaterThan(0);
    expect((await chatA.next('shouted')).data).toBe('HI');
    expect((await chatB.next('shouted')).data).toBe('HI');

    // WsServer.of(path) targets one gateway's room; to() reaches the room on every gateway.
    server.of('/game').to('lobby').emit('only-game', 1);
    expect((await game.next('only-game')).data).toBe(1);
    expect(server.to('lobby', 'everyone', 2)).toBeGreaterThan(0);

    for (const ws of [chatA, chatB, game]) expect((await ws.next('everyone')).data).toBe(2);

    expect(game.messages.some((m) => m.event === 'said' || m.event === 'shouted')).toBe(false);
    expect(chatA.messages.some((m) => m.event === 'only-game')).toBe(false);

    for (const ws of [chatA, chatB, game]) await ws.close();
  });

  test('emit() reaches every client of a gateway, or of every gateway', async () => {
    const chat = await connectWs(new URL('/chat', base));
    const game = await connectWs(new URL('/game', base));
    const server = app.get(WsServer);

    expect(server.of('/chat').size).toBe(1);
    server.of('/chat').emit('chat-only', 'c');
    expect((await chat.next('chat-only')).data).toBe('c');
    server.emit('all', 'x');
    expect((await chat.next('all')).data).toBe('x');
    expect((await game.next('all')).data).toBe('x');
    expect(game.messages.some((m) => m.event === 'chat-only')).toBe(false);
    await chat.close();
    await game.close();
  });

  test('broadcasts from outside a gateway (a service) with the fluent and the short form', async () => {
    class Notifier {
      private readonly ws = inject(WsServer);
      notify(room: string) {
        return [this.ws.to(room).emit('notice', 'a'), this.ws.to(room, 'notice', 'b')];
      }
    }
    @Module({ providers: [Notifier, ChatGateway] })
    class M {}
    const other = await Bunavel.create(M);
    const server = await listenLocal(other);
    const ws = await connectWs(new URL('/chat', server.url));

    await ws.request('join', 'r');
    const statuses = other.get(Notifier).notify('r');

    expect(statuses.every((s) => s > 0)).toBe(true);
    expect((await ws.next('notice')).data).toBe('a');
    expect((await ws.next('notice')).data).toBe('b');
    expect(other.get(Notifier).notify('empty')).toEqual([0, 0]);
    await ws.close();
    await other.close();
    // Not listening: nothing is sent.
    expect(other.get(WsServer).to('r', 'x')).toBe(0);
  });
});
