/**
 * A Redis streams reader whose group is gone (TEST_REDIS_URL): after a DEL, every entry of the
 * new stream is delivered, even with ids at or below the last one the reader was given (XADD's
 * ids start over: the same ms, or explicit ids); after an XGROUP DESTROY with the key still
 * there, nothing the reader was given comes again. Explicit ids make each case exact.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { StreamsReader } from '../packages/microservices/src/transports/redis/streams/streams-read';
import { RunningEntries } from '../packages/microservices/src/transports/redis/streams/streams-reclaim';
import { fieldsOf } from '../packages/microservices/src/transports/redis/streams/streams-keys';
import { captureLogs } from './fixtures/microservices-helpers';

const REDIS_URL = process.env.TEST_REDIS_URL;

const opened: Array<() => void> = [];

afterEach(() => {
  for (const close of opened.splice(0).reverse()) close();
});

let tests = 0;

/** The Redis server's version as [major, minor] (0, 0 without TEST_REDIS_URL). */
const version = await (async () => {
  if (!REDIS_URL) return [0, 0];

  const raw = new RedisClient(REDIS_URL);
  const info = String(await raw.send('INFO', ['server']));

  raw.close();
  const [, major = '0', minor = '0'] = /redis_version:(\d+)\.(\d+)/.exec(info) ?? [];

  return [Number(major), Number(minor)];
})();
const atLeast = (major: number, minor = 0) =>
  version[0]! > major || (version[0] === major && version[1]! >= minor);

/**
 * A stream of its own with group `g` at its end (after `before`), and a reader on it, opened
 * after `between` was added.
 */
async function setup(before: string[] = [], between: string[] = []) {
  const key = `bvtest:recover${++tests}${crypto.randomUUID().slice(0, 6)}:in`;
  const raw = new RedisClient(REDIS_URL);

  opened.push(() => raw.close());

  for (const id of before) await raw.send('XADD', [key, id, 'd', id]);

  await raw.send('XGROUP', ['CREATE', key, 'g', '$', 'MKSTREAM']);

  for (const id of between) await raw.send('XADD', [key, id, 'd', id]);

  const logs = captureLogs();

  /** Another reader of group `g` (a server of its own), as `consumer`. */
  const open = async (consumer: string) => {
    const reader = await StreamsReader.open(new RedisClient(REDIS_URL), () => undefined, {
      group: 'g',
      consumer,
      streams: [{ key, route: key }],
      block: 50,
      running: new RunningEntries(),
      logger: logs.logger,
    });

    opened.push(() => reader.close());

    /** The ids the reader is given over a few reads (one may only make the group again). */
    return async () => {
      const ids: string[] = [];

      for (let i = 0; i < 4; i++) ids.push(...(await reader.read(10)).map((e) => e.id));

      return ids;
    };
  };

  const read = await open('me');

  /** Adds entries with explicit ids, each with fields of its own unless `d` is given. */
  const add = async (ids: string[], d = 'new') => {
    for (const id of ids) await raw.send('XADD', [key, id, 'd', `${d} ${id}`]);
  };

  return { key, raw, add, read, open, logs };
}

describe.skipIf(!REDIS_URL)('Redis streams: a group made again', () => {
  test('after a DEL, entries re-added with ids at or below the last one given are delivered', async () => {
    const s = await setup();

    await s.add(['5-0'], 'old');
    expect(await s.read()).toEqual(['5-0']);
    await s.raw.send('DEL', [s.key]);
    // In the new stream before the reader finds its group gone: one below, one the same id.
    await s.add(['3-0', '5-0']);
    expect(await s.read()).toEqual(['3-0', '5-0']);
    expect(s.logs.warnings.at(-1)).toContain('made it again, from the start (a new stream)');
  });

  test('after a DEL found while the key is still gone, low ids added next are delivered', async () => {
    const s = await setup();

    await s.add(['5-0'], 'old');
    expect(await s.read()).toEqual(['5-0']);
    await s.raw.send('DEL', [s.key]);
    expect(await s.read()).toEqual([]);
    expect(s.logs.warnings.at(-1)).toContain('from the start (its key was deleted)');
    await s.add(['1-0', '5-0', '5-1']);
    expect(await s.read()).toEqual(['1-0', '5-0', '5-1']);
  });

  test('a new stream whose ids all stay below the last one given is delivered', async () => {
    const s = await setup();

    await s.add(['5-0'], 'old');
    await s.read();
    await s.raw.send('DEL', [s.key]);
    await s.add(['2-0', '4-0']);
    expect(await s.read()).toEqual(['2-0', '4-0']);
  });

  /** Two servers of one group: A makes the group again after a DEL; B never sees it gone. */
  async function twoServers() {
    const s = await setup();

    await s.add(
      Array.from({ length: 20 }, (_, i) => `${i + 1}-0`),
      'old',
    );
    expect(await s.read()).toHaveLength(20);
    // B opens on the old stream (20 entries added), then reads only the new one.
    const readB = await s.open('b');

    await s.raw.send('DEL', [s.key]);
    expect(await s.read()).toEqual([]);
    await s.add(['100-0', '101-0', '102-0']);
    expect(await readB()).toEqual(['100-0', '101-0', '102-0']);

    return { ...s, readB };
  }

  test("a server that didn't see a DEL, its group then destroyed, replays nothing it was given", async () => {
    const s = await twoServers();

    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['103-0']);
    expect(await s.readB()).toEqual(['103-0']);
  });

  test('nor once the last entry it was given is deleted (as XACKDEL does), older ones kept', async () => {
    const s = await twoServers();

    await s.raw.send('XDEL', [s.key, '102-0']);
    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['103-0']);
    expect(await s.readB()).toEqual(['103-0']);
  });

  test('an XGROUP DESTROY with the key there delivers nothing the reader was given again', async () => {
    const s = await setup();

    await s.add(['1-0', '2-0']);
    expect(await s.read()).toEqual(['1-0', '2-0']);
    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['3-0']);
    expect(await s.read()).toEqual(['3-0']);
    expect(s.logs.warnings.at(-1)).toContain('made it again, after 2-0');
  });

  test('so does one after the last entry given was XDELed, older ones kept', async () => {
    const s = await setup();

    await s.add(['1-0', '2-0']);
    expect(await s.read()).toEqual(['1-0', '2-0']);
    await s.raw.send('XDEL', [s.key, '2-0']);
    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['3-0']);
    expect(await s.read()).toEqual(['3-0']);
  });

  test.skipIf(!atLeast(8, 2))('so does one after XACKDEL took the last entry given', async () => {
    const s = await setup();

    await s.add(['1-0', '2-0']);
    expect(await s.read()).toEqual(['1-0', '2-0']);
    await s.raw.send('XACKDEL', [s.key, 'g', 'ACKED', 'IDS', '1', '2-0']);
    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['3-0']);
    expect(await s.read()).toEqual(['3-0']);
  });

  test.skipIf(!atLeast(8, 2))(
    'so does one after XTRIM ACKED took acked entries and left an older unacked one',
    async () => {
      const s = await setup();

      await s.add(['1-0', '2-0', '3-0']);
      expect(await s.read()).toEqual(['1-0', '2-0', '3-0']);
      await s.raw.send('XACK', [s.key, 'g', '2-0', '3-0']);
      await s.raw.send('XTRIM', [s.key, 'MAXLEN', '1', 'ACKED']);
      await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
      await s.add(['4-0']);
      expect(await s.read()).toEqual(['4-0']);
    },
  );

  test('so does one whose last entry given holds bytes that are not UTF-8', async () => {
    const s = await setup();

    await rawXadd(s.key, '1-0', Buffer.from([0xff, 0xfe, 0x41]));
    expect(await s.read()).toEqual(['1-0']);
    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['2-0']);
    expect(await s.read()).toEqual(['2-0']);
  });

  test('so does one whose last entry given has a field named __proto__', async () => {
    const s = await setup();

    await s.raw.send('XADD', [s.key, '1-0', '__proto__', 'x', 'd', 'y']);
    expect(await s.read()).toEqual(['1-0']);
    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['2-0']);
    expect(await s.read()).toEqual(['2-0']);
    // The entry's fields keep it too, as an own field.
    expect(Object.hasOwn(fieldsOf(['__proto__', 'x', 'k', 'evt']), '__proto__')).toBe(true);
  });

  test('so does one before anything was given: it restarts where the group was at open', async () => {
    const s = await setup(['1-0', '2-0']);

    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['3-0']);
    expect(await s.read()).toEqual(['3-0']);
  });

  test('entries added between making the group and opening the reader are not skipped', async () => {
    // The group starts after 1-0; 2-0 comes before the reader opens, then the group is lost.
    const s = await setup(['1-0'], ['2-0']);

    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['3-0']);
    expect(await s.read()).toEqual(['2-0', '3-0']);
  });

  test('after a DEL made it start over, a DESTROY replays nothing of the new stream', async () => {
    const s = await setup();

    await s.add(['5-0'], 'old');
    await s.read();
    await s.raw.send('DEL', [s.key]);
    await s.add(['3-0', '5-0']);
    expect(await s.read()).toEqual(['3-0', '5-0']);
    await s.raw.send('XGROUP', ['DESTROY', s.key, 'g']);
    await s.add(['7-0']);
    expect(await s.read()).toEqual(['7-0']);
    expect(s.logs.warnings.at(-1)).toContain('after 5-0');
  });
});

/** XADDs `key` `id` with field `d` holding `value`'s bytes as they are, over a socket of its own. */
async function rawXadd(key: string, id: string, value: Buffer): Promise<void> {
  const url = new URL(REDIS_URL!);
  const bulk = (b: Buffer) =>
    Buffer.concat([Buffer.from('$' + b.length + '\r\n'), b, Buffer.from('\r\n')]);
  const parts = ['XADD', key, id, 'd'].map((p) => bulk(Buffer.from(p)));
  const frame = Buffer.concat([Buffer.from('*5\r\n'), ...parts, bulk(value)]);

  await new Promise<void>((resolve, reject) => {
    void Bun.connect({
      hostname: url.hostname,
      port: Number(url.port || 6379),
      socket: {
        open: (socket) => void socket.write(frame),
        data: (socket, data) => {
          socket.end();

          if (data[0] === 0x2d) reject(new Error(String(data)));
          else resolve();
        },
        error: (_socket, error) => reject(error),
      },
    });
  });
}
