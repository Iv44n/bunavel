// RMQ socket write batching, without a broker: after its first frame, amqplib's muxer pass is
// one corked write, on plain TCP and TLS sockets. The broker cases are in
// microservices-rmq-batching-broker.test.ts.
import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ConnectionManager } from '../packages/microservices/src/transports/rmq/rmq-package';
import {
  batchConnectionWrites,
  batchManagerWrites,
  isBatched,
} from '../packages/microservices/src/transports/rmq/rmq-socket-batching';
import { until } from './fixtures/microservices-helpers';
import { haveCerts, slowPeer } from './fixtures/slow-peer';

const require = createRequire(import.meta.url);

type MuxCtor = new (out: net.Socket) => {
  pipeFrom(readable: PassThrough): void;
  _readIncoming(): void;
};
// amqplib's exports map hides lib/: load the muxer by path, next to its entry point.
const { Mux } = require(join(dirname(require.resolve('amqplib')), 'lib/mux.js')) as {
  Mux: MuxCtor;
};

/** Frames numbered in their first 4 bytes, as the muxer would copy them from a channel. */
const frame = (n: number, size: number) => {
  const b = Buffer.alloc(size, n & 0xff);

  b.writeUInt32BE(n, 0);

  return b;
};

for (const secure of [false, true]) {
  describe.skipIf(secure && !haveCerts)(`the batched muxer over ${secure ? 'TLS' : 'TCP'}`, () => {
    test('corks each pass after its first frame, keeps order, stops at the high-water mark', async () => {
      const peer = await slowPeer(secure);

      try {
        const mux = new Mux(peer.socket);

        expect(batchConnectionWrites({ connection: { muxer: mux } })).toBe(true);
        let passes = 0;
        const pass = mux._readIncoming;

        mux._readIncoming = function (this: typeof mux) {
          passes++;
          pass.call(this);
        };

        const corked: number[] = [];
        const write = peer.socket.write.bind(peer.socket);

        peer.socket.write = ((...args: Parameters<net.Socket['write']>) => {
          corked.push(peer.socket.writableCorked);

          return write(...args);
        }) as net.Socket['write'];
        // Two channels, each producing as amqplib's channel buffers do: stop on false.
        const channels = [
          new PassThrough({ objectMode: true }),
          new PassThrough({ objectMode: true }),
        ];

        for (const ch of channels) mux.pipeFrom(ch);

        const SIZE = 16 * 1024;
        const PER_CHANNEL = 1500; // ~48 MB in all, more than the kernel buffers hold
        let maxBuffered = 0;
        let produced = 0;
        const producing = Promise.all(
          channels.map(async (ch, c) => {
            for (let i = 0; i < PER_CHANNEL; i++) {
              maxBuffered = Math.max(maxBuffered, peer.socket.writableLength);
              produced++;

              if (!ch.write(frame(c * PER_CHANNEL + i, SIZE)))
                await new Promise((r) => ch.once('drain', r));
            }
          }),
        );

        // While the peer reads nothing, the producers are held back.
        await Bun.sleep(300);
        expect(produced).toBeLessThan(2 * PER_CHANNEL);
        peer.resume();
        await producing;
        await until(
          () => peer.received.reduce((n, b) => n + b.length, 0) === 2 * PER_CHANNEL * SIZE,
          20_000,
        );
        // At most one write per pass went out on its own; the rest were corked.
        const alone = corked.filter((c) => c === 0).length;

        expect(alone).toBeLessThanOrEqual(passes);
        expect(corked.length - alone).toBeGreaterThan(0);
        // The socket's own buffer stayed near its high-water mark, not the 48 MB produced.
        expect(maxBuffered).toBeLessThan(peer.socket.writableHighWaterMark + 64 * SIZE);
        // Each channel's frames arrive in the order written.
        const all = Buffer.concat(peer.received);
        const next = [0, PER_CHANNEL];

        for (let off = 0; off < all.length; off += SIZE) {
          const n = all.readUInt32BE(off);
          const c = n < PER_CHANNEL ? 0 : 1;

          expect(n).toBe(next[c]!);
          next[c]!++;
        }
      } finally {
        peer.close();
      }
    }, 30_000);

    test('a destroyed socket gets no more writes from the muxer', async () => {
      const peer = await slowPeer(secure);
      const errors: unknown[] = [];

      peer.socket.on('error', (e) => errors.push(e));

      try {
        const mux = new Mux(peer.socket);

        batchConnectionWrites({ connection: { muxer: mux } });
        const ch = new PassThrough({ objectMode: true });

        mux.pipeFrom(ch);
        let afterDestroy = 0;
        const write = peer.socket.write.bind(peer.socket);

        peer.socket.write = ((...args: Parameters<net.Socket['write']>) => {
          if (peer.socket.destroyed) afterDestroy++;

          return write(...args);
        }) as net.Socket['write'];

        // Queued for the muxer's next pass, then the socket goes away first.
        for (let i = 0; i < 50; i++) ch.write(frame(i, 1024));

        peer.socket.destroy();
        await Bun.sleep(20);

        for (let i = 0; i < 50; i++) ch.write(frame(i, 1024));

        await Bun.sleep(20);
        expect(afterDestroy).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        peer.close();
      }
    });
  });
}

test('a connection whose internals have another shape is left alone', () => {
  expect(batchConnectionWrites({})).toBe(false);
  expect(batchConnectionWrites({ connection: { muxer: { out: {} } } })).toBe(false);
  expect(isBatched(undefined)).toBe(false);
  // An async pass could write after it returns: not patched.
  const out = new net.Socket();
  const muxer = { out, async _readIncoming() {} };

  expect(batchConnectionWrites({ connection: { muxer } })).toBe(false);
  expect(Object.hasOwn(muxer, '_readIncoming')).toBe(true);
  expect(out.writableCorked).toBe(0);
});

test('a write made after the pass returned is not corked', async () => {
  const peer = await slowPeer(false);

  peer.resume();

  try {
    const queue = [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')];
    // A muxer that finishes its pass on a later microtask, through the `out` it read.
    const muxer = {
      out: peer.socket as { write(chunk: Uint8Array): boolean },
      _readIncoming() {
        const out = this.out;

        out.write(queue.shift()!);
        void Promise.resolve().then(() => {
          while (queue.length) out.write(queue.shift()!);
        });
      },
    };

    expect(batchConnectionWrites({ connection: { muxer } })).toBe(true);
    muxer._readIncoming();
    await until(() => peer.received.reduce((n, b) => n + b.length, 0) === 3, 2000);
    expect(Buffer.concat(peer.received).toString()).toBe('abc');
    expect(peer.socket.writableCorked).toBe(0);
  } finally {
    peer.close();
  }
});

test('a manager reports once that its connections could not be batched', () => {
  const manager = new EventEmitter() as EventEmitter & { connection: unknown };

  manager.connection = {};
  let told = 0;

  batchManagerWrites(manager as unknown as ConnectionManager, () => told++);
  manager.emit('connect', { connection: {}, url: '' });
  expect(told).toBe(1);
});
