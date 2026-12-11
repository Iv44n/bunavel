/**
 * The Redis streams reclaimer against a fake client (no Redis): refused commands, entries this
 * server runs, entries that fail to start or to be moved to the dead stream, and two servers
 * moving the same entries.
 */
import { describe, expect, setSystemTime, test } from 'bun:test';
import type { RedisClient } from 'bun';
import type { RedisStreamsOptions } from 'bunavel/microservices';
import {
  RunningEntries,
  StreamsReclaimer,
} from '../packages/microservices/src/transports/redis/streams/streams-reclaim';
import { streamsConfig } from '../packages/microservices/src/transports/redis/streams/streams-keys';
import { captureLogs } from './fixtures/microservices-helpers';

const config = (o: RedisStreamsOptions = {}) => streamsConfig({ prefix: 'bv', ...o });

/** A client answering each command from `replies` (an empty array otherwise), every call kept. */
function fakeRedis(replies: Record<string, (args: string[]) => unknown>) {
  const calls: Array<[string, string[]]> = [];
  const client = {
    send: async (command: string, args: string[]) => {
      calls.push([command, args]);

      return replies[command]?.(args) ?? [];
    },
  } as unknown as RedisClient;
  const sent = (command: string) => calls.filter(([c]) => c === command).map(([, a]) => a);

  return { client, calls, sent };
}

/** A reclaimer of `keys` (maxDeliveries 2) on `client`: its runs go to `ran`, or `run`. */
function reclaimerOf(
  client: RedisClient,
  running = new RunningEntries(),
  keys = ['k'],
  run?: (id: string) => void,
) {
  const ran: string[] = [];
  const logs = captureLogs();
  const reclaimer = new StreamsReclaimer(
    () => client,
    config({ maxDeliveries: 2 }),
    'me',
    keys.map((key) => ({ key, route: 'r' })),
    logs.logger,
    (_route, _key, id) => (run ?? ran.push.bind(ran))(id),
    false,
    undefined,
    running,
  );

  return { reclaimer, ran, logs };
}

/** XPENDING rows, idle past claimIdle: [id, deliveries]. */
const pendingRows =
  (...rows: Array<[string, number]>) =>
  () =>
    rows.map(([id, deliveries]) => [id, 'gone', 999_999, deliveries]);

/** The ids an XCLAIM names (after key, group, consumer and min-idle-time). */
const idsOf = (args: string[]) => args.slice(4).filter((a) => a.includes('-'));

describe('Redis streams reclaimer', () => {
  test('a refused XCLAIM leaves the rest of the pass running, warned once a minute per stream and kind', async () => {
    const fake = fakeRedis({
      XCLAIM: () => {
        throw new Error('NOPERM this user has no permissions');
      },
      XPENDING: pendingRows(['1-0', 1], ['2-0', 2]),
    });
    const running = new RunningEntries();

    running.add('k', '9-0');
    const { reclaimer, ran, logs } = reclaimerOf(fake.client, running, ['k', 'k2']);
    const start = Date.now();

    try {
      setSystemTime(new Date(start));
      await reclaimer.pass();
      await reclaimer.pass();
      expect(ran).toEqual([]);
      // Idle consumers dropped and the lag checked, for both streams on both passes.
      const onePass = ['CONSUMERS k', 'GROUPS k', 'CONSUMERS k2', 'GROUPS k2'];

      expect(fake.sent('XINFO').map((a) => `${a[0]} ${a[1]}`)).toEqual([...onePass, ...onePass]);
      expect(logs.errors).toEqual([]);
      // `k`: its running entries, and pending ones; `k2`: pending ones (it runs none).
      const expected = [
        'could not claim the entries running here again on "k"',
        'could not take over entries pending too long on "k"',
        'could not take over entries pending too long on "k2"',
      ];

      expect(logs.warnings.map((w) => expected.findIndex((e) => w.includes(e)))).toEqual([0, 1, 2]);
      expect(logs.warnings[1]).toContain('the Redis user needs XCLAIM');
      // A minute on, each is warned about again.
      setSystemTime(new Date(start + 61_000));
      await reclaimer.pass();
      expect(logs.warnings).toHaveLength(6);
    } finally {
      setSystemTime();
    }
  });

  test('one claimed entry that throws as it starts leaves the rest running; nulls are skipped', async () => {
    const fake = fakeRedis({
      XPENDING: pendingRows(['1-0', 1], ['2-0', 1], ['3-0', 1]),
      // 3-0 deleted (trimmed): Redis before 7 answers null for it.
      XCLAIM: () => [['1-0', ['v', '1']], null, ['2-0', ['v', '2']]],
    });
    const ran: string[] = [];

    const run = (id: string) => {
      if (id === '1-0') throw new Error('handler lookup failed');

      ran.push(id);
    };

    const { reclaimer, logs } = reclaimerOf(fake.client, undefined, ['k'], run);

    await reclaimer.pass();
    expect(ran).toEqual(['2-0']);
    expect(logs.errors.map((e) => e.message)).toEqual(['REDIS: could not run entry 1-0 of "k"']);
    expect(logs.warnings.some((w) => w.includes('XCLAIM'))).toBe(false);
  });

  test('an XCLAIM failing for another reason is logged as the pass failing, not as an ACL', async () => {
    const fake = fakeRedis({
      XPENDING: pendingRows(['1-0', 1]),
      XCLAIM: () => {
        throw new Error("READONLY You can't write against a read only replica.");
      },
    });
    const { reclaimer, logs } = reclaimerOf(fake.client);

    await reclaimer.pass();
    expect(logs.errors.map((e) => e.message)).toEqual(['REDIS: reclaiming "k" failed']);
    expect(logs.warnings).toEqual([]);
  });

  test('an entry this server runs is neither claimed nor dead-lettered', async () => {
    const fake = fakeRedis({ XPENDING: pendingRows(['1-0', 1], ['2-0', 2]) });
    const running = new RunningEntries();

    running.add('k', '1-0');
    running.add('k', '2-0');
    const { reclaimer, ran } = reclaimerOf(fake.client, running);

    await reclaimer.pass();
    expect(ran).toEqual([]);
    // Only the refresh: claimed again at once (min-idle-time 0), deliveries unchanged.
    expect(fake.sent('XCLAIM')).toEqual([['k', 'bunavel', 'me', '0', '1-0', '2-0', 'JUSTID']]);
    expect(fake.sent('XRANGE')).toEqual([]);
    expect(fake.sent('XACK')).toEqual([]);
  });

  test('claims first, then dead-letters: entries the dead stream refuses hold up nothing else', async () => {
    const fake = fakeRedis({
      XPENDING: pendingRows(['1-0', 2], ['2-0', 3], ['3-0', 1], ['4-0', 2]),
      XCLAIM: (args) =>
        args.includes('JUSTID') ? idsOf(args) : idsOf(args).map((id) => [id, ['v', id]]),
      XRANGE: ([, id]) => [[id, ['v', id!]]],
      XADD: (args) => {
        if (args.includes('1-0') || args.includes('4-0'))
          throw new Error('OOM command not allowed');

        return '5-0';
      },
    });
    const { reclaimer, ran, logs } = reclaimerOf(fake.client);

    await reclaimer.pass();
    expect(ran).toEqual(['3-0']);
    const commands = fake.calls.map(([c, a]) =>
      c === 'XCLAIM' && a.includes('JUSTID') ? 'XCLAIM JUSTID' : c,
    );

    expect(commands.slice(0, 3)).toEqual(['XPENDING', 'XCLAIM', 'XCLAIM JUSTID']);
    expect(fake.sent('XADD')).toHaveLength(3);
    expect(fake.sent('XACK')).toEqual([['k', 'bunavel', '2-0']]);
    // One line for the pass, counted, with the first failure.
    expect(logs.errors.map((e) => e.message)).toEqual([
      'REDIS: could not move 2 entries of "k" to its dead stream (first: 1-0)',
    ]);
    expect((logs.errors[0]!.error as Error).message).toBe('OOM command not allowed');
    expect(logs.warnings.filter((w) => w.includes('moved to its dead stream'))).toEqual([
      'REDIS: entry 2-0 of "k" was delivered 3 times (maxDeliveries 2): moved to its dead stream',
    ]);
  });

  test('of two servers dead-lettering at once, only the one whose XCLAIM got an entry moves it', async () => {
    const fake = fakeRedis({
      XPENDING: pendingRows(['1-0', 2], ['2-0', 2]),
      // Another server claimed 1-0 first.
      XCLAIM: () => ['2-0'],
      XRANGE: ([, id]) => [[id, ['v', id!]]],
    });
    const { reclaimer } = reclaimerOf(fake.client);

    await reclaimer.pass();
    expect(fake.sent('XCLAIM')).toEqual([['k', 'bunavel', 'me', '60000', '1-0', '2-0', 'JUSTID']]);
    expect(fake.sent('XRANGE')).toEqual([['k', '2-0', '2-0']]);
    expect(fake.sent('XACK')).toEqual([['k', 'bunavel', '2-0']]);
  });

  test('an entry out of deliveries but deleted meanwhile is acked without a warning', async () => {
    const fake = fakeRedis({ XPENDING: pendingRows(['1-0', 2]), XCLAIM: () => ['1-0'] });
    const { reclaimer, logs } = reclaimerOf(fake.client);

    await reclaimer.pass();
    expect(fake.sent('XADD')).toEqual([]);
    expect(fake.sent('XACK')).toEqual([['k', 'bunavel', '1-0']]);
    expect(logs.warnings).toEqual([]);
  });

  test('claimInterval, stretched by its jitter, must be below claimIdle', () => {
    const build = (claimInterval: number) =>
      new StreamsReclaimer(
        () => undefined,
        config({ claimIdle: 100, claimInterval }),
        'me',
        [],
        captureLogs().logger,
        () => {},
      );

    expect(() => build(100)).toThrow('streams.claimInterval (100 ms) times 1.2');
    // 90 ms can stretch to 108 ms, past an idle time of 100 ms.
    expect(() => build(90)).toThrow('must be below streams.claimIdle (100 ms)');
    expect(() => build(80)).not.toThrow();
  });
});
