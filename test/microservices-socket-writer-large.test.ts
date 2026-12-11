// The TCP send path for large frames: the first of a tick written at once (not joined on the
// microtask), header and JSON apart, in order with the small frames around them, and
// within the same limits. A request is serialized once.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { Socket } from 'bun';
import { Controller, Module } from 'bunavel';
import { MessagePattern } from 'bunavel/microservices';
import {
  SocketWriter,
  WRITE_THROUGH,
} from '../packages/microservices/src/transports/tcp/socket-writer';
import { WriterClosedError } from '../packages/microservices/src/transports/tcp/writer-closed.error';
import { closeAll, startTcp, tcpClient } from './fixtures/microservices-helpers';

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
const big = (char = 'x') => JSON.stringify(char.repeat(WRITE_THROUGH));

describe('SocketWriter: large frames', () => {
  test('go out during writeFrame(), header then JSON, the JSON not copied', async () => {
    const fake = fakeSocket(10_000_000);
    const writer = new SocketWriter(asSocket(fake));
    const json = big();

    expect(writer.writeFrame(json)).toBe(true);
    // Before any microtask: the caller's next work doesn't hold it.
    expect(fake.writes).toEqual([`${json.length}#`, json]);
    expect(fake.writes[1]).toBe(json);
    await writer.flushed();
    expect(writer.buffered).toBe(0);
  });

  test('only the first of a tick goes out at once: the ones after are joined on the flush', async () => {
    const fake = fakeSocket(10_000_000);
    const writer = new SocketWriter(asSocket(fake));
    const json = big();

    writer.writeFrame(json);
    writer.writeFrame(json);
    writer.write('1#c');
    writer.writeFrame(json);
    expect(fake.writes).toHaveLength(2);
    await Promise.resolve();
    expect(fake.writes).toHaveLength(3);
    const frame = `${json.length}#${json}`;

    expect(fake.writes[2]).toBe(`${frame}1#c${frame}`);
  });

  test('one written while small frames wait joins them, in order', async () => {
    const fake = fakeSocket(10_000_000);
    const writer = new SocketWriter(asSocket(fake));
    const json = big();

    writer.write('1#a');
    writer.writeFrame(json);
    expect(fake.writes).toEqual([]);
    await Promise.resolve();
    expect(fake.writes).toEqual([`1#a${json.length}#${json}`]);
  });

  test('a stream’s large items join the hold once one is under way', async () => {
    const fake = fakeSocket(10_000_000);
    const writer = new SocketWriter(asSocket(fake));
    const json = big();

    writer.write('1#a', true);
    await Promise.resolve();
    writer.write('1#b', true);
    writer.writeFrame(json, true);
    await Promise.resolve();
    expect(fake.writes).toEqual(['1#a']);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.writes).toEqual(['1#a', `1#b${json.length}#${json}`]);
  });

  test('write() of a large frame goes out at once too; as a stream item, on the microtask', async () => {
    const fake = fakeSocket(10_000_000);
    const writer = new SocketWriter(asSocket(fake));
    const frame = `${big().length}#${big()}`;

    writer.write(frame, true);
    expect(fake.writes).toHaveLength(0);
    await Promise.resolve();
    writer.write(frame);
    expect(fake.writes).toHaveLength(2);
    expect(decoder.decode(new Uint8Array(fake.taken))).toBe(frame + frame);
  });

  test('a partial write keeps every frame intact and in order', async () => {
    const json = big('é');
    const all = `1#a${json.length}#${json}1#b`;

    for (const first of [0, 1, 4, 5, 6, 100]) {
      const fake = fakeSocket(first);
      const writer = new SocketWriter(asSocket(fake));

      writer.write('1#a');
      writer.writeFrame(json);
      writer.write('1#b');
      await Promise.resolve();

      while (writer.buffered > 0) {
        fake.capacity = 7_000;
        writer.drain();
      }

      await writer.flushed();
      expect(decoder.decode(new Uint8Array(fake.taken))).toBe(all);
    }
  });

  test('past maxSendBuffer the connection is dropped before anything is written', async () => {
    const fake = fakeSocket(10_000_000);
    const overflows: number[] = [];
    const json = big();
    const writer = new SocketWriter(asSocket(fake), {
      maxSendBuffer: json.length,
      onOverflow: (bytes) => overflows.push(bytes),
    });

    expect(writer.writeFrame(json)).toBe(false);
    expect(fake.writes).toEqual([]);
    expect(overflows).toEqual([`${json.length}#`.length + json.length]);
    expect(writer.isClosed).toBe(true);
    // The frame was lost: flushed() rejects, for a small frame too.
    await expect(writer.flushed()).rejects.toBeInstanceOf(WriterClosedError);
    const small = new SocketWriter(asSocket(fakeSocket(100)), { maxSendBuffer: 2 });

    expect(small.write('1#a')).toBe(false);
    await expect(small.flushed()).rejects.toBeInstanceOf(WriterClosedError);
  });

  test('a write the socket refuses (-1) closes the writer, and flushed() rejects', async () => {
    const dead = { writes: 0, write: () => (dead.writes++, -1) };
    const writer = new SocketWriter(dead as unknown as Socket<unknown>);

    expect(writer.writeFrame(big())).toBe(false);
    expect(dead.writes).toBe(1);
    await expect(writer.flushed()).rejects.toBeInstanceOf(WriterClosedError);
    // Frames whose flush hits a dead socket: their waiter is told too.
    const later = new SocketWriter({ write: () => -1 } as unknown as Socket<unknown>);

    later.write('1#a');
    later.writeFrame(big());
    const waiting = later.flushed();

    await Promise.resolve();
    await expect(waiting).rejects.toBeInstanceOf(WriterClosedError);
  });

  test('a frame the socket took all of resolves, though a later one in the tick is lost', async () => {
    // The next frame hits a dead socket on the flush.
    let calls = 0;
    const dying = { write: (d: string) => (++calls > 2 ? -1 : encoder.encode(d).length) };
    const writer = new SocketWriter(dying as unknown as Socket<unknown>);

    writer.writeFrame(big());
    const first = writer.flushed();

    writer.write('1#b');
    const second = writer.flushed();

    await expect(first).resolves.toBeUndefined();
    await expect(second).rejects.toBeInstanceOf(WriterClosedError);
    // The next frame overflows maxSendBuffer.
    const json = big();
    const capped = new SocketWriter(asSocket(fakeSocket(10_000_000)), {
      maxSendBuffer: json.length + 10,
    });

    capped.writeFrame(json);
    const sent = capped.flushed();

    expect(capped.writeFrame(big() + big())).toBe(false);
    await expect(sent).resolves.toBeUndefined();
  });

  test('past the high-water mark the writer is backlogged until the socket takes it', async () => {
    const fake = fakeSocket(0);
    let writable = 0;
    const writer = new SocketWriter(asSocket(fake), {
      highWaterMark: 1000,
      onWritable: () => writable++,
    });

    writer.writeFrame(big());
    expect(writer.backlogged).toBe(true);
    const waiting = writer.writable();

    fake.capacity = 10_000_000;
    writer.drain();
    await waiting;
    expect(writable).toBe(1);
    expect(writer.buffered).toBe(0);
  });
});

@Controller()
class Echo {
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Echo] })
class EchoModule {}

describe('over TCP', () => {
  test('a large request is serialized once, and a large reply arrives intact', async () => {
    const { port } = await startTcp(EchoModule);
    const client = tcpClient(port);

    await client.connect();
    const payload = { rows: Array.from({ length: 2000 }, (_, i) => ({ i, name: `row-${i}` })) };
    const stringify = spyOn(JSON, 'stringify');

    try {
      const sent = client.send('echo', payload);

      sent.toPromise().catch(() => {});
      const ofPayload = () =>
        stringify.mock.calls.filter(([value]) => (value as { data?: unknown })?.data === payload);

      expect(ofPayload()).toHaveLength(1);
      expect(await sent).toEqual(payload);
    } finally {
      stringify.mockRestore();
    }
  });
});
