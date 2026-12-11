/**
 * The pieces of the Redis wildcard subscriber that need no server: its RESP reader (frames
 * split and joined, every bound), its URL parsing, and its glob matching, checked against a
 * real Redis's PSUBSCRIBE matching when TEST_REDIS_URL is set.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import {
  globMatch,
  globMatchOnAnyRedis,
} from '../packages/microservices/src/transports/redis/redis-glob';
import { connectionTarget } from '../packages/microservices/src/transports/redis/redis-target';
import {
  encodeCommand,
  RespError,
  RespOversized,
  RespProtocolError,
  RespReader,
  type RespValue,
} from '../packages/microservices/src/transports/redis/resp-reader';
import { closeEdge, track } from './fixtures/microservices-edge';

afterEach(closeEdge);

const REDIS_URL = process.env.TEST_REDIS_URL;
const bytes = (text: string) => new TextEncoder().encode(text);

const readAll = (reader: RespReader, text: string | Uint8Array) => {
  const out: RespValue[] = [];

  reader.push(typeof text === 'string' ? bytes(text) : text, (v) => out.push(v));

  return out;
};

describe('RESP reader', () => {
  const frames =
    '+OK\r\n-ERR nope\r\n:42\r\n$4\r\nhé!\r\n$-1\r\n' +
    '*4\r\n$8\r\npmessage\r\n$3\r\na.*\r\n$3\r\na.b\r\n$2\r\nhi\r\n*0\r\n>2\r\n:1\r\n_\r\n';
  const expected: RespValue[] = [
    'OK',
    new RespError('ERR nope'),
    42,
    'hé!',
    null,
    ['pmessage', 'a.*', 'a.b', 'hi'],
    [],
    [1, null],
  ];

  test('several frames in one chunk', () => {
    expect(readAll(new RespReader(1024), frames)).toEqual(expected);
  });

  test('frames split at every byte (a UTF-8 character too)', () => {
    const out: RespValue[] = [];
    const reader = new RespReader(1024);

    for (const byte of bytes(frames)) reader.push(new Uint8Array([byte]), (v) => out.push(v));

    expect(out).toEqual(expected);
    expect(reader.buffered).toBe(0);
  });

  test('frames split at random points', () => {
    const all = bytes(frames.repeat(50));

    for (let run = 0; run < 20; run++) {
      const out: RespValue[] = [];
      const reader = new RespReader(1024);

      for (let at = 0; at < all.length;) {
        const next = Math.min(all.length, at + 1 + Math.floor(Math.random() * 40));

        reader.push(all.subarray(at, next), (v) => out.push(v));
        at = next;
      }

      expect(out.length).toBe(expected.length * 50);
      expect(out.slice(-expected.length)).toEqual(expected);
    }
  });

  test('a bulk string over the limit is skipped as it arrives, and the next frame read', () => {
    const reader = new RespReader(200);
    const big = `*4\r\n$8\r\npmessage\r\n$3\r\na.*\r\n$3\r\na.b\r\n$100\r\n${'x'.repeat(100)}\r\n`;
    const out: RespValue[] = [];

    for (const part of [big.slice(0, 50), big.slice(50, 90), big.slice(90), '+OK\r\n'])
      reader.push(bytes(part), (v) => out.push(v));

    expect(out).toEqual([['pmessage', 'a.*', 'a.b', new RespOversized(100)], 'OK']);
    // Nothing of it was kept.
    expect(reader.buffered).toBe(0);
  });

  test('the bulk strings of one frame are bounded in all, not one by one', () => {
    const reader = new RespReader(60);
    const out = readAll(reader, '*3\r\n$6\r\naaaaaa\r\n$6\r\nbbbbbb\r\n$2\r\ncc\r\n');

    expect(out).toEqual([['aaaaaa', new RespOversized(6), new RespOversized(2)]]);
    // The next frame starts afresh.
    expect(readAll(reader, '$8\r\nbbbbbbbb\r\n')).toEqual(['bbbbbbbb']);
  });

  test('bulk strings kept in one frame may add up to the budget exactly, not a byte more', () => {
    // Lines cost their bytes and 16 each: *2 (20), $10 (21) + 10, $10 (21) + 10 = 82.
    const frame = `*2\r\n$10\r\n${'a'.repeat(10)}\r\n$10\r\n${'b'.repeat(10)}\r\n`;

    expect(readAll(new RespReader(82), frame)).toEqual([['a'.repeat(10), 'b'.repeat(10)]]);
    expect(readAll(new RespReader(81), frame)).toEqual([['a'.repeat(10), new RespOversized(10)]]);
  });

  test('a bulk string must end with CRLF', () => {
    expect(() => readAll(new RespReader(64), '$2\r\nabXY')).toThrow('not ended by CRLF');
  });

  test('lines and elements count against a frame’s budget, not only bulk strings', () => {
    // Many simple strings in nested arrays: nothing to skip, so past the budget is an error.
    const inner = `*1000\r\n${'+aaaaaaaaaaaaaaaa\r\n'.repeat(1000)}`;

    expect(() => readAll(new RespReader(1024), `*100\r\n${inner.repeat(100)}`)).toThrow(
      'a reply over 1024',
    );
    // The same within budget is read.
    const read = readAll(new RespReader(64 << 20), `*100\r\n${inner.repeat(100)}`);

    expect((read[0] as RespValue[]).length).toBe(100);
  });

  test('header lines, array sizes and nesting are bounded', () => {
    expect(() => readAll(new RespReader(1024), '+'.repeat(70_000))).toThrow(
      'a header line too long',
    );
    expect(() => readAll(new RespReader(1024), '*100000\r\n')).toThrow(RespProtocolError);
    expect(() => readAll(new RespReader(1024), '*1\r\n'.repeat(9))).toThrow('nested too deep');
    expect(readAll(new RespReader(1024), `${'*1\r\n'.repeat(8)}:1\r\n`)).toEqual([
      [[[[[[[[1]]]]]]]],
    ]);
  });

  test('an unknown type byte fails', () => {
    expect(() => readAll(new RespReader(1024), '?x\r\n')).toThrow(RespProtocolError);
  });

  test('a long array split at every byte is read once, in linear time', () => {
    const many = `*1000\r\n${':1\r\n'.repeat(1000)}`;
    const reader = new RespReader(1 << 20);
    const out: RespValue[] = [];
    const started = performance.now();

    for (const byte of bytes(many)) reader.push(new Uint8Array([byte]), (v) => out.push(v));

    expect((out[0] as RespValue[]).length).toBe(1000);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('commands are encoded as arrays of bulk strings', () => {
    expect(new TextDecoder().decode(encodeCommand(['PSUBSCRIBE', 'a.*', 'é']))).toBe(
      '*3\r\n$10\r\nPSUBSCRIBE\r\n$3\r\na.*\r\n$2\r\né\r\n',
    );
  });
});

describe('Redis URLs for the pattern subscriber', () => {
  test('host, port, credentials, db and TLS, as Bun reads them', () => {
    expect(connectionTarget('redis://localhost', undefined)).toMatchObject({
      hostname: 'localhost',
      port: 6379,
      tls: undefined,
      username: undefined,
      password: undefined,
      db: 0,
      label: 'redis://localhost',
    });
    expect(connectionTarget('rediss://u%40x:p%3Aw@cache:6380/3', undefined)).toMatchObject({
      hostname: 'cache',
      port: 6380,
      tls: true,
      username: 'u@x',
      password: 'p:w',
      db: 3,
      label: 'rediss://cache:6380',
    });
    expect(
      connectionTarget('redis://:secret@[::1]:7000', { rejectUnauthorized: false }),
    ).toMatchObject({
      hostname: '::1',
      port: 7000,
      tls: { rejectUnauthorized: false },
      password: 'secret',
    });
    expect(connectionTarget('valkey://h:1', undefined)).toMatchObject({
      hostname: 'h',
      tls: undefined,
    });
    expect(connectionTarget('valkeys://h', undefined).tls).toBe(true);
    expect(connectionTarget('redis+tls://h', undefined).tls).toBe(true);
    expect(connectionTarget('h:7001', undefined)).toMatchObject({ hostname: 'h', port: 7001 });
    expect(connectionTarget('redis+unix:///tmp/r.sock', undefined)).toMatchObject({
      unix: '/tmp/r.sock',
      tls: undefined,
    });
    expect(connectionTarget('redis+tls+unix:///tmp/r.sock', undefined)).toMatchObject({
      unix: '/tmp/r.sock',
      tls: true,
    });
    expect(connectionTarget('redis://h', true).tls).toBe(true);
    // A literal `%` (not percent-encoding) is taken as it is.
    expect(connectionTarget('redis://u:50%@h', undefined).password).toBe('50%');
  });

  test('errors never repeat the credentials', () => {
    const message = (url: string) => {
      try {
        connectionTarget(url, undefined);

        return '';
      } catch (error) {
        return (error as Error).message;
      }
    };

    for (const url of ['http://u:hunter2@h', 'redis://u:hunter2@h/x', 'redis://u:hunter2@[bad'])
      expect(message(url)).not.toContain('hunter2');

    expect(message('http://h')).toContain('redis://');
    expect(message('redis://h/x')).toContain('database number');
  });
});

describe('glob matching', () => {
  const cases: Array<[string, string, boolean]> = [
    ['a.*', 'a.b', true],
    ['a.*', 'a.', true],
    ['a.*', 'b.a', false],
    ['a*', 'a', true],
    ['a?c', 'abc', true],
    ['a?c', 'ac', false],
    ['[abc]x', 'bx', true],
    ['[^abc]x', 'bx', false],
    ['[a-c]x', 'cx', true],
    ['[c-a]x', 'bx', true],
    ['a\\*b', 'a*b', true],
    ['a\\*b', 'axb', false],
    ['*.created', 'users.v2.created', true],
    ['u*s*d', 'users.created', true],
    ['[ab', 'a', true],
    // `[a-]` is the range from `a` to `]` (swapped: `]` to `a`), and the class runs on.
    ['[a-]x', 'x', true],
    ['[a-]x', ']', true],
    ['[a-]x', '_', true],
    ['[a-]x', 'b', false],
    // Bytes, as Redis sees them: `é` is two.
    ['g.??', 'g.é', true],
    ['g.?', 'g.é', false],
  ];

  test('a range with a byte from 0x80 up is unsure: Redis builds disagree on it', () => {
    // `é` is 0xC3 0xA9: the range is `a` to 0xC3, which is -61 where `char` is signed.
    expect(globMatchOnAnyRedis('h.[a-é]', 'h.x')).toBe('unsure');
    expect(globMatchOnAnyRedis('h.[a-z]', 'h.x')).toBe(true);
    expect(globMatchOnAnyRedis('h.é', 'h.é')).toBe(true);
    // Seeded: every non-ASCII range case is either decided the same both ways, or unsure.
    let seed = 11;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const ends = ['a', 'z', 'é', '😀', ']', '^'];
    const texts = ['a', 'z', 'é', '😀', 'x', ']', 'ÿ'];
    let unsure = 0;

    for (let i = 0; i < 2000; i++) {
      const extra = random(2) ? ends[random(ends.length)] : '';
      const pattern = `[${extra}${ends[random(ends.length)]}-${ends[random(ends.length)]}]`;
      const text = texts[random(texts.length)]!;
      const result = globMatchOnAnyRedis(pattern, text);

      if (result === 'unsure') unsure++;
      else expect(result).toBe(globMatch(pattern, text));
    }

    expect(unsure).toBeGreaterThan(0);
  });

  test.each(cases)('%p against %p', (pattern, text, matches) => {
    expect(globMatch(pattern, text)).toBe(matches);
  });

  test.skipIf(!REDIS_URL)('agrees with Redis on random patterns and channels', async () => {
    const client = new RedisClient(REDIS_URL!);
    const pub = { client };

    track({ close: async () => client.close() });
    const alphabet = ['a', 'b', '.', '*', '?', '[', ']', '^', '-', '\\'];
    const pick = (n: number, from: string[]) =>
      Array.from({ length: n }, () => from[Math.floor(Math.random() * from.length)]).join('');
    const prefix = `glob${crypto.randomUUID().slice(0, 6)}:`;

    for (let round = 0; round < 10; round++) {
      const sub = new RedisClient(REDIS_URL!);
      const pattern = prefix + pick(1 + Math.floor(Math.random() * 6), alphabet);

      await sub.send('PSUBSCRIBE', [pattern]);

      for (let i = 0; i < 30; i++) {
        const channel =
          prefix + pick(Math.floor(Math.random() * 6), ['a', 'b', '.', '*', '?', '[']);
        const delivered = (await pub.client.publish(channel, 'x')) > 0;

        expect([pattern, channel, globMatch(pattern, channel)]).toEqual([
          pattern,
          channel,
          delivered,
        ]);
      }

      sub.close();
    }
  });

  // KEYS matches with the same function as PSUBSCRIBE: thousands of pairs in one command.
  test.skipIf(!REDIS_URL)(
    'agrees with Redis on every short text: ASCII (`[x-]` too) and multi-byte characters',
    async () => {
      const redis = new RedisClient(REDIS_URL!);
      const prefix = `globk${crypto.randomUUID().slice(0, 6)}:`;

      track({ close: async () => redis.close() });
      let seed = 7;
      const random = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
      const alphabets: Array<[string[], string[], number, number]> = [
        [
          ['a', 'b', '-', ']', '.', '^', '\\'],
          ['a', 'b', '*', '?', '[', ']', '^', '-', '\\', '.'],
          3,
          400,
        ],
        [['a', 'é', '😀', 'z'], ['a', 'é', '😀', '*', '?', '[', ']', '-', 'z', '^'], 3, 400],
      ];

      for (const [textAlphabet, patternAlphabet, length, rounds] of alphabets) {
        let texts = [''];
        const all: string[] = [];

        for (let l = 0; l < length; l++) {
          texts = texts.flatMap((t) => textAlphabet.map((a) => t + a));
          all.push(...texts);
        }

        await redis.send(
          'MSET',
          all.flatMap((t) => [prefix + t, '1']),
        );
        const mismatches: string[] = [];

        for (let r = 0; r < rounds; r++) {
          let pattern = '';

          for (let i = 1 + random(6); i > 0; i--)
            pattern += patternAlphabet[random(patternAlphabet.length)];

          const keys = new Set((await redis.send('KEYS', [prefix + pattern])) as string[]);

          for (const t of all) {
            // A non-ASCII range depends on the Redis build: 'unsure' is right on any.
            const ours = globMatchOnAnyRedis(pattern, t);

            if (ours !== 'unsure' && ours !== keys.has(prefix + t))
              mismatches.push(`${JSON.stringify(pattern)} ${JSON.stringify(t)}`);
          }
        }

        await redis.send(
          'DEL',
          all.map((t) => prefix + t),
        );
        expect(mismatches.slice(0, 5)).toEqual([]);
      }
    },
    30_000,
  );
});
