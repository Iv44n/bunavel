// The TCP send path: strings written straight to the socket, partial writes of multi-byte
// text, and a stream's items joined into a few writes.
import { afterEach, describe, expect, test } from 'bun:test';
import type { Socket } from 'bun';
import { Controller, Module } from 'bunavel';
import { encodeFrame, MessagePattern } from 'bunavel/microservices';
import { SocketWriter } from '../packages/microservices/src/transports/tcp/socket-writer';
import { utf8Remainder } from '../packages/microservices/src/transports/tcp/utf8-remainder';
import { closeAll, startTcp, tcpClient, until } from './fixtures/microservices-helpers';

afterEach(closeAll);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A socket that takes `capacity` bytes, then nothing until given more. Records each write. */
function fakeSocket(capacity: number) {
  const taken: number[] = [];
  const writes: Array<string | Uint8Array> = [];
  const fake = {
    capacity,
    taken,
    writes,
    write(data: string | Uint8Array) {
      writes.push(data);
      const bytes = typeof data === 'string' ? encoder.encode(data) : data;
      const n = Math.min(bytes.length, fake.capacity);

      fake.capacity -= n;

      for (let i = 0; i < n; i++) taken.push(bytes[i]!);

      return n;
    },
  };

  return fake;
}

const asSocket = (fake: ReturnType<typeof fakeSocket>) => fake as unknown as Socket<unknown>;
const text = (bytes: number[]) => decoder.decode(new Uint8Array(bytes));
const join = (chunks: Uint8Array[]) => Buffer.concat(chunks);
const microtask = () => Promise.resolve();

/** Keeps the thread busy for `ms`, as CPU work does. */
const spin = (ms: number) => {
  const end = performance.now() + ms;

  while (performance.now() < end);
};

const turn = () => new Promise((resolve) => setImmediate(resolve));

describe('utf8Remainder', () => {
  test('is the bytes after any cut, for ASCII, multi-byte text, surrogate pairs and lone surrogates', () => {
    for (const sample of ['plain ascii', 'aé€😀b', '😀😀', '€x', 'x\ud800y', 'é']) {
      const bytes = encoder.encode(sample);

      for (let cut = 0; cut <= bytes.length; cut++)
        expect([...join(utf8Remainder(sample, cut))]).toEqual([...bytes.subarray(cut)]);
    }
  });
});

describe('SocketWriter: strings straight to the socket', () => {
  test('a frame the socket takes whole is written as the string, not copied to bytes', async () => {
    const fake = fakeSocket(1000);
    const writer = new SocketWriter(asSocket(fake));

    writer.write('3#"é"');
    await writer.flushed();
    expect(fake.writes).toEqual(['3#"é"']);
    expect(writer.buffered).toBe(0);
  });

  test('a partial write cutting a UTF-8 sequence at any byte still delivers every frame intact', async () => {
    const frames = ['5#"aé€"', '6#"😀😀"', '4#"x€"', '3#"é"'];
    const all = frames.join('');
    const size = encoder.encode(all).length;

    for (let first = 0; first <= size; first++) {
      const fake = fakeSocket(first);
      const writer = new SocketWriter(asSocket(fake));

      for (const frame of frames) writer.write(frame);

      await Bun.sleep(0);
      expect(writer.buffered).toBe(size - first);

      // The rest trickles out a byte or three at a time, cutting sequences again.
      while (writer.buffered > 0) {
        fake.capacity = 1 + (fake.taken.length % 3);
        writer.drain();
      }

      await writer.flushed();
      expect(text(fake.taken)).toBe(all);
    }
  });

  test('more frames written while a partial write is queued follow it, in order', async () => {
    const fake = fakeSocket(4);
    const writer = new SocketWriter(asSocket(fake));

    writer.write('😀é');
    await Bun.sleep(0);
    writer.write('€!');
    await Bun.sleep(0);
    fake.capacity = 100;
    writer.drain();
    await writer.flushed();
    expect(text(fake.taken)).toBe('😀é€!');
  });
});

describe('SocketWriter: frames written with more', () => {
  test('the first goes out at once, the ones following closely in a few writes', async () => {
    const fake = fakeSocket(1_000_000);
    const writer = new SocketWriter(asSocket(fake));

    for (let i = 0; i < 100; i++) {
      writer.write(`1#${i % 10}`, true);
      await microtask(); // Microtasks between items, as an async generator has.
    }

    expect(fake.writes[0]).toBe('1#0');
    const flushed = writer.flushed();

    await turn();
    await flushed;
    // Held 1 ms at most: a busy machine may split them a little more.
    expect(fake.writes.length).toBeLessThan(10);
    expect(text(fake.taken)).toBe(Array.from({ length: 100 }, (_, i) => `1#${i % 10}`).join(''));
  });

  test('a producer busy between items (CPU work, no turn) still sends each as it goes', async () => {
    const fake = fakeSocket(1_000_000);
    const writer = new SocketWriter(asSocket(fake));

    for (let i = 0; i < 5; i++) {
      spin(3);
      writer.write(`1#${i}`, true);
      await microtask();
    }

    expect(fake.writes).toEqual(['1#0', '1#1', '1#2', '1#3', '1#4']);
  });

  test('items held while the event loop never turns go out after 1 ms', async () => {
    const fake = fakeSocket(1_000_000);
    const writer = new SocketWriter(asSocket(fake));
    const started = performance.now();
    let n = 0;

    while (performance.now() - started < 10) {
      writer.write(`1#${n++ % 10}`, true);
      spin(0.05);
      await microtask();
    }

    // About one write per ms, without the event loop turning once.
    expect(fake.writes.length).toBeGreaterThanOrEqual(4);
  });

  test('a frame without more (a stream’s last packet) goes out on the microtask, with them', async () => {
    const fake = fakeSocket(1_000_000);
    const writer = new SocketWriter(asSocket(fake));

    writer.write('1#1', true);
    writer.write('1#2', true);
    writer.write('1#3');
    await microtask();
    await microtask();
    expect(fake.writes).toEqual(['1#11#21#3']);
    await turn();
    expect(fake.writes).toHaveLength(1);
  });

  test('past the high-water mark they are flushed at once', async () => {
    const fake = fakeSocket(1_000_000);
    const writer = new SocketWriter(asSocket(fake), { highWaterMark: 100 });

    writer.write('1#1', true);
    await microtask();
    writer.write('x'.repeat(60), true);
    writer.write('x'.repeat(60), true);
    await microtask();
    expect(fake.writes).toHaveLength(2);
    expect(writer.buffered).toBe(0);
  });

  test('close() cancels the end-of-turn flush', async () => {
    const fake = fakeSocket(1_000_000);
    const writer = new SocketWriter(asSocket(fake));

    writer.write('1#1', true);
    await microtask();
    writer.write('1#2', true);
    const flushed = writer.flushed().catch((e: unknown) => e);

    writer.close();
    await turn();
    expect(fake.writes).toEqual(['1#1']);
    expect(await flushed).toBeInstanceOf(Error);
  });
});

@Controller()
class Streams {
  @MessagePattern('stream')
  async *stream(n: number) {
    for (let i = 0; i < n; i++) yield { i };
  }
  @MessagePattern('busy')
  async *busy(n: number) {
    for (let i = 0; i < n; i++) {
      spin(5);
      yield { i };
    }
  }
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Streams] })
class StreamsModule {}

describe('over TCP', () => {
  test('a 500-item stream arrives in a few reads, not one per item', async () => {
    const { port } = await startTcp(StreamsModule);
    let reads = 0;
    let buffer = '';
    const socket = await Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: {
        data(_s, chunk) {
          reads++;
          buffer += decoder.decode(chunk, { stream: true });
        },
      },
    });

    socket.write(encodeFrame({ pattern: 'stream', data: 500, id: 's' }));
    await until(() => buffer.includes('"isDisposed":true'));
    socket.end();
    expect(buffer.match(/"response"/g)).toHaveLength(500);
    // One write per item before: about 200 reads.
    expect(reads).toBeLessThan(50);
  });

  test('a stream whose producer never lets the event loop turn still delivers as it goes', async () => {
    const { port } = await startTcp(StreamsModule);
    // The reader runs in a worker: this thread is busy producing the stream.
    const source = `self.onmessage = async (event) => {
      const { port, frame } = event.data;
      const started = Date.now();
      const arrivals = [];
      let buffer = '';
      const decoder = new TextDecoder();
      const socket = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data(_s, chunk) {
        buffer += decoder.decode(chunk, { stream: true });
        const items = buffer.split('"response"').length - 1;
        while (arrivals.length < items) arrivals.push(Date.now() - started);
        if (buffer.includes('"isDisposed":true')) { socket.end(); postMessage(arrivals); }
      } } });
      socket.write(frame);
    };`;
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));

    try {
      const arrivals = await new Promise<number[]>((resolve) => {
        worker.onmessage = (event: MessageEvent<number[]>) => resolve(event.data);
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker, not a window
        worker.postMessage({ port, frame: encodeFrame({ pattern: 'busy', data: 30, id: 'b' }) });
      });

      expect(arrivals).toHaveLength(30);
      // 30 items of 5 ms each: held until the end, every one would arrive after 150 ms.
      expect(arrivals[0]!).toBeLessThan(75);
      expect(arrivals[14]!).toBeLessThan(130);
    } finally {
      worker.terminate();
    }
  });

  test('a multi-byte reply larger than the socket takes at once arrives intact', async () => {
    const { port } = await startTcp(StreamsModule);
    const client = tcpClient(port);
    const big = 'é😀€x'.repeat(500_000);

    expect(await client.send('echo', big)).toBe(big);
  });
});
