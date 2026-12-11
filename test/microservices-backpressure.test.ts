// Slow and non-reading peers: the send queue, backpressure, maxSendBuffer and bounded close().
import { afterEach, describe, expect, test } from 'bun:test';
import type { Socket } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  encodeFrame,
  EventPattern,
  MessagePattern,
  RpcConnectionError,
  Transport,
} from 'bunavel/microservices';
import { SocketWriter } from '../packages/microservices/src/transports/tcp/socket-writer';
import { WriterClosedError } from '../packages/microservices/src/transports/tcp/writer-closed.error';
import {
  captureLogs,
  closeAll,
  startTcp,
  tcpClient,
  until,
} from './fixtures/microservices-helpers';

afterEach(closeAll);

/** A socket that takes `capacity` bytes, then nothing until given more. */
function fakeSocket(capacity: number) {
  const taken: number[] = [];
  const fake = {
    capacity,
    taken,
    write(data: string | Uint8Array) {
      // As Bun's socket does, a string is written as its UTF-8 bytes.
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      const n = Math.min(bytes.length, fake.capacity);

      fake.capacity -= n;

      for (let i = 0; i < n; i++) taken.push(bytes[i]!);

      return n;
    },
  };

  return fake;
}

const asSocket = (fake: ReturnType<typeof fakeSocket>) => fake as unknown as Socket<unknown>;
const text = (bytes: number[]) => new TextDecoder().decode(new Uint8Array(bytes));

describe('SocketWriter', () => {
  test('queues what the socket did not take and sends it, in order, on drain()', async () => {
    const fake = fakeSocket(3);
    const writer = new SocketWriter(asSocket(fake));

    writer.write('abc');
    writer.write('def');
    writer.write('ghé');
    await Bun.sleep(0);
    expect(text(fake.taken)).toBe('abc');
    expect(writer.buffered).toBe(7);
    fake.capacity = 4;
    writer.drain();
    expect(text(fake.taken)).toBe('abcdefg');
    fake.capacity = 100;
    writer.drain();
    expect(text(fake.taken)).toBe('abcdefghé');
    expect(writer.buffered).toBe(0);
    await writer.flushed();
  });

  test('20,000 queued frames drain in linear time', async () => {
    const fake = fakeSocket(0);
    const writer = new SocketWriter(asSocket(fake), { highWaterMark: Infinity });
    const frame = 'x'.repeat(100);

    for (let i = 0; i < 20_000; i++) {
      writer.write(frame);

      // A tick per frame, so each one is its own queued chunk.
      if (i % 100 === 0) await Bun.sleep(0);
    }

    await Bun.sleep(0);
    const started = performance.now();

    while (writer.buffered > 0) {
      fake.capacity = 1000;
      writer.drain();
    }

    expect(performance.now() - started).toBeLessThan(1000);
    expect(fake.taken.length).toBe(2_000_000);
  });

  test('past the high-water mark it is backlogged until the socket catches up', async () => {
    const fake = fakeSocket(0);
    let writable = 0;
    const writer = new SocketWriter(asSocket(fake), {
      highWaterMark: 10,
      onWritable: () => writable++,
    });

    writer.write('x'.repeat(20));
    expect(writer.backlogged).toBe(true);
    let woke = false;

    void writer.writable().then(() => (woke = true));
    await Bun.sleep(0);
    expect(woke).toBe(false);
    fake.capacity = 15;
    writer.drain();
    await Bun.sleep(0);
    expect(writer.backlogged).toBe(false);
    expect(woke).toBe(true);
    expect(writable).toBe(1);
  });

  test('past maxSendBuffer the writer closes and reports the overflow', async () => {
    const fake = fakeSocket(0);
    const overflows: number[] = [];
    const writer = new SocketWriter(asSocket(fake), {
      maxSendBuffer: 100,
      onOverflow: (bytes) => overflows.push(bytes),
    });

    expect(writer.write('x'.repeat(60))).toBe(true);
    const flushed = writer.flushed();

    expect(writer.write('x'.repeat(60))).toBe(false);
    expect(overflows).toEqual([120]);
    expect(writer.isClosed).toBe(true);
    expect(await flushed.catch((e: unknown) => e)).toBeInstanceOf(WriterClosedError);
    expect(writer.write('more')).toBe(false);
  });
});

let handled = 0;
let streamed = 0;
const events: number[] = [];

@Controller()
class Big {
  @MessagePattern('big')
  big(n: number) {
    handled++;

    return 'x'.repeat(n);
  }
  @MessagePattern('stream')
  async *stream(n: number) {
    const chunk = 'y'.repeat(1000);

    for (let i = 0; i < n; i++) {
      streamed++;
      yield chunk;
    }
  }
  @EventPattern('event')
  event(n: number) {
    events.push(n);
  }
}
@Module({ controllers: [Big] })
class BigModule {}

/** A raw connection that reads only when told to; counts the bytes it received. */
async function lazyReader(port: number) {
  let received = 0;
  let closed = false;
  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port,
    socket: {
      data(_s, chunk) {
        received += chunk.length;
      },
      close() {
        closed = true;
      },
      error() {},
    },
  });

  socket.pause();

  return {
    socket,
    get received() {
      return received;
    },
    get closed() {
      return closed;
    },
  };
}

describe('backpressure (TCP server)', () => {
  test('a peer that stops reading stops being served until it reads again', async () => {
    const { port } = await startTcp(BigModule);
    const peer = await lazyReader(port);

    handled = 0;
    let frames = '';

    for (let i = 0; i < 100; i++)
      frames += encodeFrame({ pattern: 'big', data: 1_000_000, id: `${i}` });

    peer.socket.write(frames);
    await Bun.sleep(500);
    // Kernel buffers take a few replies; the rest wait, unhandled.
    expect(handled).toBeLessThan(40);
    peer.socket.resume();
    await until(() => handled === 100 && peer.received >= 100_000_000, 15_000);
  });

  test('a streamed reply pauses while the peer is not reading', async () => {
    const { port } = await startTcp(BigModule);
    const peer = await lazyReader(port);

    streamed = 0;
    peer.socket.write(encodeFrame({ pattern: 'stream', data: 100_000, id: 's' }));
    await Bun.sleep(500);
    expect(streamed).toBeLessThan(20_000);
    const paused = streamed;

    await Bun.sleep(200);
    expect(streamed - paused).toBeLessThan(100);
    peer.socket.resume();
    await until(() => streamed === 100_000, 15_000);
  });

  async function startStalling(writeStallTimeout: number) {
    const app = await Bunavel.createMicroservice(BigModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0, writeStallTimeout },
      drainTimeout: 200,
    });
    const logs = captureLogs();

    app.logger = logs.logger;
    await app.listen();

    return { app, logs };
  }

  test('a peer that reads nothing for writeStallTimeout is dropped, with a warning', async () => {
    const { app, logs } = await startStalling(300);

    try {
      const requests = await lazyReader(app.port!);
      let frames = '';

      for (let i = 0; i < 20; i++)
        frames += encodeFrame({ pattern: 'big', data: 1_000_000, id: `${i}` });

      requests.socket.write(frames);
      const stream = await lazyReader(app.port!);

      stream.socket.write(encodeFrame({ pattern: 'stream', data: 100_000, id: 's' }));
      await until(() => requests.closed && stream.closed, 3000);
      const warned = logs.warnings.filter((w) => w.includes('(writeStallTimeout)'));

      expect(warned).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  /** A reader that takes one chunk, then waits `gap` ms before the next (about 512 KiB/gap). */
  async function throttledReader(port: number, gap: number, stopAfter = Infinity) {
    const peer = await lazyReader(port);
    let stopped = false;

    void (async () => {
      while (!peer.closed && peer.received < stopAfter) {
        peer.socket.resume();
        await Bun.sleep(1);
        peer.socket.pause();
        await Bun.sleep(gap);
      }

      stopped = true;
    })();

    return Object.assign(peer, { stopped: () => stopped });
  }

  test('a throttled peer drains one reply far larger than its rate × writeStallTimeout', async () => {
    const { app, logs } = await startStalling(300);

    try {
      // ~2-5 MB/s against a 300ms timeout: the reply takes seconds, each read comes in time.
      const peer = await throttledReader(app.port!, 100);

      peer.socket.write(encodeFrame({ pattern: 'big', data: 20_000_000, id: '1' }));
      await until(() => peer.received >= 20_000_000 || peer.closed, 20_000);
      expect(peer.closed).toBe(false);
      expect(logs.warnings).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('a peer that reads part of a reply and then stops is dropped', async () => {
    const { app, logs } = await startStalling(300);

    try {
      const peer = await throttledReader(app.port!, 50, 1_000_000);

      peer.socket.write(encodeFrame({ pattern: 'big', data: 20_000_000, id: '1' }));
      await until(() => peer.stopped());
      const stoppedAt = Date.now();

      await until(() => peer.closed, 3000);
      expect(Date.now() - stoppedAt).toBeLessThan(1000);
      expect(logs.warnings.some((w) => w.includes('took none of the'))).toBe(true);
    } finally {
      await app.close();
    }
  });

  test('a slow peer that keeps reading is not dropped', async () => {
    const { app, logs } = await startStalling(300);

    try {
      const peer = await lazyReader(app.port!);

      streamed = 0;
      peer.socket.write(encodeFrame({ pattern: 'stream', data: 20_000, id: 's' }));
      const started = Date.now();
      const producing = () => streamed < 20_000;

      while (producing() && Date.now() - started < 15_000) {
        peer.socket.resume();
        await Bun.sleep(5);
        peer.socket.pause();
        await Bun.sleep(150);
      }

      peer.socket.resume();
      await until(() => streamed === 20_000, 5000);
      expect(peer.closed).toBe(false);
      expect(logs.warnings).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('a reply past maxSendBuffer drops the connection, with a warning', async () => {
    const app = await Bunavel.createMicroservice(BigModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0, maxSendBuffer: 64 * 1024 },
    });
    const logs = captureLogs();

    app.logger = logs.logger;
    await app.listen();

    try {
      const client = tcpClient(app.port!);
      const error = await client
        .send('big', 1_000_000)
        .toPromise()
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RpcConnectionError);
      expect(logs.warnings.some((w) => w.includes('maxSendBuffer'))).toBe(true);
      expect(await client.send('big', 10)).toBe('x'.repeat(10));
    } finally {
      await app.close();
    }
  });
});

/** A server that accepts, never reads, and can drop its connections. */
function deafServer() {
  const sockets = new Set<Socket<undefined>>();
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open(socket) {
        socket.pause();
        sockets.add(socket);
      },
      data() {},
    },
  });

  return {
    port: server.port,
    drop: () => {
      for (const socket of sockets) socket.terminate();
    },
    stop: () => server.stop(true),
  };
}

describe('client against a peer that stops reading', () => {
  test('emit() rejects when the connection drops before the event was sent', async () => {
    const server = deafServer();

    try {
      const client = tcpClient(server.port);
      const sent = client.emit('event', 'z'.repeat(32 * 1024 * 1024));
      let settled = false;

      void sent.catch(() => {}).finally(() => (settled = true));
      await Bun.sleep(200);
      expect(settled).toBe(false);
      server.drop();
      expect(await sent.catch((e: unknown) => e)).toBeInstanceOf(RpcConnectionError);
    } finally {
      server.stop();
    }
  });

  test('close() gives up flushing after a second', async () => {
    const server = deafServer();

    try {
      const client = createClient({
        transport: Transport.TCP,
        // A deaf server never answers the native wire's hello: nothing would be sent at all.
        wire: 'nest',
        options: { host: '127.0.0.1', port: server.port },
      });

      void client.emit('event', 'z'.repeat(32 * 1024 * 1024)).catch(() => {});
      await Bun.sleep(100);
      const started = Date.now();

      await client.close();
      expect(Date.now() - started).toBeLessThan(1600);
    } finally {
      server.stop();
    }
  });

  test('connectTimeout bounds a connect that never completes', async () => {
    const client = createClient({
      transport: Transport.TCP,
      // TEST-NET-1 (RFC 5737): nothing answers, so the connect hangs or fails.
      options: { host: '192.0.2.1', port: 9, connectTimeout: 200 },
    });

    try {
      const started = Date.now();

      expect(await client.connect().catch((e: unknown) => e)).toBeInstanceOf(RpcConnectionError);
      expect(await client.emit('event', 1).catch((e: unknown) => e)).toBeInstanceOf(
        RpcConnectionError,
      );
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await client.close();
    }
  });
});
