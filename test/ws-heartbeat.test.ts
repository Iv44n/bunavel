import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import { connectWs } from 'bunavel/testing';
import {
  IDLE_CLOSE_CODE,
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayDisconnect,
  type WsClient,
} from 'bunavel/ws';
import { listenLocal, LOOPBACK } from './fixtures/listen';

const disconnects: Array<{ path: string; code: number; reason: string }> = [];

@WebSocketGateway('/hb', { origin: '*', heartbeat: { interval: 40, timeout: 40 } })
class HeartbeatGateway implements OnGatewayDisconnect {
  handleDisconnect(_client: WsClient, code: number, reason: string) {
    disconnects.push({ path: '/hb', code, reason });
  }
  @SubscribeMessage('ping')
  ping() {
    return 'pong';
  }
}

// A timeout longer than the interval: later pings must not reset the oldest unanswered one.
@WebSocketGateway('/hb-long', { origin: '*', heartbeat: { interval: 20, timeout: 90 } })
class LongTimeoutGateway implements OnGatewayDisconnect {
  handleDisconnect(_client: WsClient, code: number, reason: string) {
    disconnects.push({ path: '/hb-long', code, reason });
  }
  @SubscribeMessage('ping')
  ping() {
    return 'pong';
  }
}

@WebSocketGateway('/idle', { origin: '*', idleTimeout: 120 })
class IdleGateway implements OnGatewayDisconnect {
  handleDisconnect(_client: WsClient, code: number, reason: string) {
    disconnects.push({ path: '/idle', code, reason });
  }
  @SubscribeMessage('ping')
  ping() {
    return 'pong';
  }
}

@Module({ providers: [HeartbeatGateway, LongTimeoutGateway, IdleGateway] })
class AppModule {}

let app: Application;
let port: number;
let base: URL;

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  const server = await listenLocal(app);

  port = server.port!;
  base = server.url;
});
afterAll(() => app.close());

/**
 * A peer that completes the WebSocket handshake and then reads nothing and answers nothing,
 * like a phone that lost its network: its pings go unanswered.
 */
function deadPeer(path: string): Promise<{ closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    let opened = false;
    let buffer = '';
    let closedAt: (t: number) => void;
    const closed = new Promise<number>((r) => (closedAt = r));

    void Bun.connect({
      hostname: LOOPBACK,
      port,
      socket: {
        open(socket) {
          socket.write(
            `GET ${path} HTTP/1.1\r\nHost: ${LOOPBACK}:${port}\r\nUpgrade: websocket\r\n` +
              'Connection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
              'Sec-WebSocket-Version: 13\r\n\r\n',
          );
        },
        data(_socket, data) {
          if (opened) return; // pings: ignored

          buffer += data.toString('latin1');

          if (!buffer.includes('\r\n\r\n')) return;

          opened = true;

          if (!buffer.startsWith('HTTP/1.1 101')) reject(new Error(buffer));
          else resolve({ closed });
        },
        close() {
          closedAt(Date.now());
        },
        error(_socket, error) {
          reject(error);
        },
      },
    });
  });
}

describe('heartbeat', () => {
  test('a peer that never answers pings is terminated, and handleDisconnect runs', async () => {
    disconnects.length = 0;
    const started = Date.now();
    const peer = await deadPeer('/hb');
    const closedAt = await peer.closed;

    // Within a ping interval plus the pong timeout (and some slack for timers).
    expect(closedAt - started).toBeLessThan(400);
    expect(disconnects).toEqual([{ path: '/hb', code: 1006, reason: '' }]);
  });

  test('with a timeout longer than the interval, a dead peer is still terminated', async () => {
    disconnects.length = 0;
    const started = Date.now();
    const peer = await deadPeer('/hb-long');
    const closedAt = await peer.closed;

    expect(closedAt - started).toBeGreaterThanOrEqual(80);
    expect(closedAt - started).toBeLessThan(600);
    expect(disconnects).toEqual([{ path: '/hb-long', code: 1006, reason: '' }]);
  });

  test('with a timeout longer than the interval, a live client stays connected', async () => {
    const ws = await connectWs(new URL('/hb-long', base));

    await Bun.sleep(300);
    expect(ws.raw.readyState).toBe(WebSocket.OPEN);
    await ws.close();
  });

  test('a client that answers pings stays connected', async () => {
    const ws = await connectWs(new URL('/hb', base));

    await Bun.sleep(250); // several rounds
    expect(ws.raw.readyState).toBe(WebSocket.OPEN);
    expect(await ws.request('ping')).toBe('pong');
    await ws.close();
  });
});

describe('idle timeout', () => {
  test('a connection that sends nothing is closed with 4408', async () => {
    disconnects.length = 0;
    const ws = await connectWs(new URL('/idle', base));
    const started = Date.now();
    const closed = await ws.closed;
    const elapsed = Date.now() - started;

    expect(closed).toEqual({ code: IDLE_CLOSE_CODE, reason: 'Idle timeout' });
    expect(elapsed).toBeGreaterThanOrEqual(110);
    expect(elapsed).toBeLessThan(600);
    expect(disconnects).toEqual([{ path: '/idle', code: IDLE_CLOSE_CODE, reason: 'Idle timeout' }]);
  });

  test('messages keep a connection open (pongs alone do not)', async () => {
    const ws = await connectWs(new URL('/idle', base));

    for (let i = 0; i < 8; i++) {
      await Bun.sleep(40);
      expect(await ws.request('ping')).toBe('pong');
    }

    expect(ws.raw.readyState).toBe(WebSocket.OPEN);
    await ws.close();
  });
});

describe('options', () => {
  test('bad heartbeat and idleTimeout values fail where they are written', () => {
    expect(() => WebSocketGateway('/x', { heartbeat: { interval: 0, timeout: 10 } })).toThrow(
      /heartbeat must be false or \{ interval, timeout \}/,
    );
    expect(() =>
      WebSocketGateway('/x', {
        heartbeat: { interval: 10 } as { interval: number; timeout: number },
      }),
    ).toThrow(/heartbeat/);
    expect(() => WebSocketGateway('/x', { idleTimeout: -5 })).toThrow(/idleTimeout must be/);
    expect(() => WebSocketGateway('/x', { heartbeat: false, idleTimeout: 1000 })).not.toThrow();
  });
});
