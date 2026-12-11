// WebSocket backpressure, pinned to https://bun.com/docs/runtime/http/websockets#backpressure:
// send() returns the bytes sent, -1 when queued under backpressure, 0 when dropped.
// A paused Bun WebSocket client stops reading, so the server really does back up.
import { describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsServer,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayDrain,
  type WsClient,
  type WsCtx,
} from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const LIMIT = 64 * 1024;
const CHUNK = 'x'.repeat(16 * 1024);

/** Records lifecycle calls so tests can await them. */
class Recorder {
  readonly clients: WsClient[] = [];
  readonly drained: WsClient[] = [];
  readonly closed: Array<{ client: WsClient; code: number }> = [];
  async until(check: () => boolean, ms = 3000) {
    for (const end = Date.now() + ms; !check();) {
      if (Date.now() > end) throw new Error('timed out');

      await Bun.sleep(5);
    }
  }
}

function makeGateway(path: string, options: Parameters<typeof WebSocketGateway>[1]) {
  @WebSocketGateway(path, options)
  class Gateway implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayDrain {
    static readonly recorder = new Recorder();
    handleConnection(client: WsClient) {
      Gateway.recorder.clients.push(client);
      client.join('room');
    }
    handleDisconnect(client: WsClient, code: number) {
      Gateway.recorder.closed.push({ client, code });
    }
    handleDrain(client: WsClient) {
      Gateway.recorder.drained.push(client);
    }
    @SubscribeMessage('pause')
    pause(ctx: WsCtx) {
      ctx.client.pause();

      return { paused: ctx.client.isPaused };
    }
  }

  return Gateway;
}

async function start(gateways: Function[]) {
  @Module({ providers: gateways as never })
  class M {}
  const app = await Bunavel.create(M);
  const server = await listenLocal(app);
  const open = (path: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const url = new URL(path, server.url);

      url.protocol = 'ws:';
      const ws = new WebSocket(url);

      ws.onopen = () => resolve(ws);
      ws.onerror = () => reject(new Error('connection failed'));
    });

  return { app, server, open, ws: app.get(WsServer) };
}

/** Sends chunks until `stop(status)`; yields now and then so the socket can fill up. */
async function flood(client: WsClient, stop: (status: number) => boolean): Promise<number[]> {
  const statuses: number[] = [];

  for (let i = 0; i < 10_000; i++) {
    const status = client.send('chunk', CHUNK);

    statuses.push(status);

    if (stop(status)) return statuses;

    if (i % 20 === 0) await Bun.sleep(1);
  }

  throw new Error(`never stopped: last status ${statuses.at(-1)}`);
}

describe('WebSocket backpressure', () => {
  test('send() reports bytes, then -1 (queued), then 0 (dropped); handleDrain fires after resume', async () => {
    const Gateway = makeGateway('/bp', { backpressureLimit: LIMIT });
    const rec = Gateway.recorder;
    const { app, open, ws } = await start([Gateway]);

    try {
      const socket = await open('/bp');
      let received = 0;

      socket.onmessage = () => received++;
      await rec.until(() => rec.clients.length === 1);
      const client = rec.clients[0]!;
      const frame = JSON.stringify({ event: 'chunk', data: CHUNK }).length;

      expect(socket.pause()).toBe(true); // the client stops reading
      const queued = await flood(client, (s) => s === -1);

      expect(queued.slice(0, -1).every((s) => s === frame)).toBe(true);
      expect(client.bufferedAmount).toBeGreaterThan(0);
      // The room fan-out reports the same: one member is backpressured.
      expect(ws.to('room', 'note', 'hi')).toBe(-1);

      const dropped = await flood(client, (s) => s === 0);

      expect(dropped.at(-1)).toBe(0);
      expect(client.bufferedAmount).toBeGreaterThanOrEqual(LIMIT);
      expect(client.send('more')).toBe(0);
      // Dropped for at least one member, so the fan-out reports 0 too.
      expect(ws.to('room', 'note', 'hi')).toBe(0);
      expect(ws.subscriberCount('room')).toBe(1);
      // Drain may already have fired once if the OS socket buffer took a little more while
      // flooding, but the queue can only empty once the client reads again.
      const drainsBefore = rec.drained.length;

      socket.resume();
      await rec.until(() => rec.drained.length > drainsBefore && client.bufferedAmount === 0);
      expect(rec.drained.every((c) => c === client)).toBe(true);
      expect(client.send('after', 1)).toBeGreaterThan(0);
      expect(ws.to('room', 'note', 'hi')).toBeGreaterThan(0);
      await rec.until(() => received > queued.length);
      socket.close();
    } finally {
      await app.close();
    }
  });

  test('closeOnBackpressureLimit closes the connection (1006) instead of dropping', async () => {
    const Gateway = makeGateway('/bp-close', {
      backpressureLimit: LIMIT,
      closeOnBackpressureLimit: true,
    });
    const rec = Gateway.recorder;
    const { app, open } = await start([Gateway]);

    try {
      const socket = await open('/bp-close');
      const closed = new Promise<number>((r) => (socket.onclose = (e) => r(e.code)));

      await rec.until(() => rec.clients.length === 1);
      socket.pause();
      await flood(rec.clients[0]!, (s) => s === 0);
      // The server drops the connection without waiting for the stalled client...
      await rec.until(() => rec.closed.length === 1);
      expect(rec.closed[0]).toEqual({ client: rec.clients[0]!, code: 1006 });
      // ...which only notices once it reads again.
      socket.resume();
      expect(await closed).toBe(1006);
      expect(rec.clients[0]!.send('late')).toBe(0);
    } finally {
      await app.close();
    }
  });

  test('client.pause() stops reading inbound messages until resume()', async () => {
    const Gateway = makeGateway('/bp-pause', {});
    const rec = Gateway.recorder;
    const { app, open } = await start([Gateway]);

    try {
      const socket = await open('/bp-pause');
      const reply = new Promise((r) => (socket.onmessage = (e) => r(JSON.parse(String(e.data)))));

      socket.send(JSON.stringify({ event: 'pause' }));
      expect(await reply).toEqual({ event: 'pause', data: { paused: true } });
      const client = rec.clients[0]!;

      expect(client.isPaused).toBe(true);
      client.resume();
      expect(client.isPaused).toBe(false);
      socket.close();
    } finally {
      await app.close();
    }
  });

  test('WsServer.to() returns 0 before listen() and for an empty room', async () => {
    const Gateway = makeGateway('/bp-empty', {});

    @Module({ providers: [Gateway] })
    class M {}
    const app = await Bunavel.create(M);
    const ws = app.get(WsServer);

    expect(ws.to('room', 'x')).toBe(0);
    await listenLocal(app);

    try {
      expect(ws.to('nobody-here', 'x')).toBe(0);
      expect(ws.subscriberCount('nobody-here')).toBe(0);
    } finally {
      await app.close();
    }

    expect(ws.to('room', 'x')).toBe(0); // closed again
  });

  test('perMessageDeflate is negotiated; a compressed send arrives intact', async () => {
    const Gateway = makeGateway('/bp-deflate', { perMessageDeflate: true });
    const rec = Gateway.recorder;
    const { app, open } = await start([Gateway]);

    try {
      const socket = await open('/bp-deflate');

      expect(socket.extensions).toContain('permessage-deflate');
      await rec.until(() => rec.clients.length === 1);
      const client = rec.clients[0]!;
      const got = new Promise((r) => (socket.onmessage = (e) => r(JSON.parse(String(e.data)))));
      const plain = client.send('big', CHUNK);

      expect(plain).toBe(JSON.stringify({ event: 'big', data: CHUNK }).length);
      expect(await got).toEqual({ event: 'big', data: CHUNK });
      // The status counts the uncompressed payload, so the wire saving isn't visible here;
      // this pins that a compressed send is accepted and arrives intact.
      const again = new Promise((r) => (socket.onmessage = (e) => r(JSON.parse(String(e.data)))));

      expect(client.send('big', CHUNK, true)).toBe(plain);
      expect(await again).toEqual({ event: 'big', data: CHUNK });
      socket.close();
    } finally {
      await app.close();
    }
  });
});

describe('server-wide gateway options', () => {
  const boot = async (...gateways: Function[]) => {
    @Module({ providers: gateways as never })
    class M {}
    const app = await Bunavel.create(M);

    return app.init().finally(() => app.close());
  };

  test('gateways must agree on options Bun applies to the whole server', async () => {
    const A = makeGateway('/a', { backpressureLimit: LIMIT });
    const B = makeGateway('/b', { backpressureLimit: LIMIT * 2 });

    await expect(boot(A, B)).rejects.toThrow(/different backpressureLimit values/);
    const C = makeGateway('/c', { closeOnBackpressureLimit: true });
    const D = makeGateway('/d', { closeOnBackpressureLimit: false });

    await expect(boot(C, D)).rejects.toThrow(/closeOnBackpressureLimit/);
    const E = makeGateway('/e', { perMessageDeflate: { compress: '16KB' } });
    const F = makeGateway('/f', { perMessageDeflate: true });

    await expect(boot(E, F)).rejects.toThrow(/perMessageDeflate/);
  });

  test('the same value, or setting it on one gateway only, is fine', async () => {
    await boot(
      makeGateway('/g', { backpressureLimit: LIMIT, perMessageDeflate: true }),
      makeGateway('/h', { backpressureLimit: LIMIT, perMessageDeflate: true }),
      makeGateway('/i', {}),
    );
    await boot(
      makeGateway('/j', { perMessageDeflate: { compress: '16KB', decompress: true } }),
      makeGateway('/k', { perMessageDeflate: { decompress: true, compress: '16KB' } }),
    );
    // Normalized per Bun's docs before comparing.
    await boot(
      makeGateway('/l', { perMessageDeflate: true }),
      makeGateway('/m', { perMessageDeflate: { compress: true, decompress: 'shared' } }),
    );
    await boot(
      makeGateway('/n', { perMessageDeflate: false }),
      makeGateway('/o', { perMessageDeflate: { compress: 'disable', decompress: false } }),
    );
    await expect(
      boot(
        makeGateway('/p', { perMessageDeflate: true }),
        makeGateway('/q', { perMessageDeflate: { compress: 'dedicated', decompress: true } }),
      ),
    ).rejects.toThrow(/perMessageDeflate/);
  });

  test('closeOnBackpressureLimit and perMessageDeflate are validated at decoration time', () => {
    for (const bad of ['yes', 1, null]) {
      expect(() => WebSocketGateway('/x', { closeOnBackpressureLimit: bad as never })).toThrow(
        /@WebSocketGateway\('\/x'\): closeOnBackpressureLimit must be a boolean/,
      );
    }

    for (const bad of [
      'shared',
      1,
      null,
      [],
      { compress: 'fast' },
      { compress: '5KB' },
      { level: 9 },
      { decompress: 1 },
    ]) {
      expect(() => WebSocketGateway('/x', { perMessageDeflate: bad as never })).toThrow(
        /@WebSocketGateway\('\/x'\): perMessageDeflate/,
      );
    }

    for (const ok of [true, false, {}, { compress: '256KB', decompress: 'dedicated' }] as const) {
      expect(() => WebSocketGateway('/x', { perMessageDeflate: ok })).not.toThrow();
    }
  });

  test('backpressureLimit is validated at decoration time', () => {
    for (const bad of [-1, 1.5, 2 ** 32, Number.NaN]) {
      expect(() => WebSocketGateway('/x', { backpressureLimit: bad })).toThrow(
        /backpressureLimit must be an integer/,
      );
    }

    expect(() => WebSocketGateway('/x', { backpressureLimit: 0 })).not.toThrow();
  });
});
