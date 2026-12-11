/**
 * The Redis wildcard server's pattern subscriber against a fake Redis: the handshake,
 * frames split and joined, bounds on every command (a server that accepts but never
 * answers), reconnects with backoff, oversized messages, error replies and close().
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { Socket } from 'bun';
import { RespPatternSubscriber } from '../packages/microservices/src/transports/redis/redis-pattern-subscriber';
import { RespReader } from '../packages/microservices/src/transports/redis/resp-reader';
import { closeEdge, track, waitFor } from './fixtures/microservices-edge';

afterEach(closeEdge);

const bytes = (text: string) => new TextEncoder().encode(text);

type Mode = 'answer' | 'silent' | 'refuse';

/** A fake Redis: records commands; `mode` answers them, ignores them, or drops each connection. */
function fakeRedis(replies: Record<string, string> = {}) {
  const commands: string[][] = [];
  const sockets = new Set<Socket<RespReader>>();
  const state = { mode: 'answer' as Mode, accepted: 0 };
  const server = Bun.listen<RespReader>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: (s) => {
        state.accepted++;

        if (state.mode === 'refuse') return void s.terminate();

        s.data = new RespReader(64 << 20);
        sockets.add(s);
      },
      data: (s, chunk) =>
        s.data.push(chunk, (value) => {
          const args = value as string[];

          commands.push(args);

          if (state.mode !== 'answer') return;

          const fixed = replies[args[0]!];

          if (fixed) return void s.write(fixed);

          if (args[0] === 'AUTH' || args[0] === 'SELECT') s.write('+OK\r\n');
          else if (args[0] === 'PING') s.write('*2\r\n$4\r\npong\r\n$0\r\n\r\n');
          else if (args[0] === 'PSUBSCRIBE' || args[0] === 'PUNSUBSCRIBE') {
            const kind = args[0].toLowerCase();
            let out = '';

            args.slice(1).forEach((p, i) => {
              // Long patterns are confirmed by number: a reply this fake writes at once.
              const name = p.length > 100 ? String(i) : p;

              out += `*3\r\n$${kind.length}\r\n${kind}\r\n$${Buffer.byteLength(name)}\r\n${name}\r\n:${i + 1}\r\n`;
            });
            s.write(out);
          }
        }),
      close: (s) => void sockets.delete(s),
    },
  });

  track({ close: async () => void server.stop(true) });

  return {
    url: `redis://127.0.0.1:${server.port}`,
    port: server.port,
    commands,
    state,
    get connections() {
      return sockets.size;
    },
    send: (raw: string | Uint8Array) => sockets.forEach((s) => s.write(raw)),
    drop: () => sockets.forEach((s) => s.terminate()),
    stop: () => server.stop(true),
  };
}

const pmessage = (pattern: string, channel: string, message: string) =>
  [`*4\r\n$8\r\npmessage\r\n`, pattern, channel, message]
    .map((part, i) => (i === 0 ? part : `$${Buffer.byteLength(part)}\r\n${part}\r\n`))
    .join('');

function subscriber(
  url: string,
  opts: { maxBytes?: number; timeout?: number; ping?: number } = {},
) {
  const got: string[][] = [];
  const errors: string[] = [];
  const oversized: Array<[string, number]> = [];
  const sub = new RespPatternSubscriber(url, undefined, (...m) => void got.push(m), {
    maxBytes: opts.maxBytes ?? 1 << 20,
    timeout: opts.timeout ?? 1000,
    pingInterval: opts.ping,
    onOversized: (channel, size) => void oversized.push([channel, size]),
    onError: (e) => void errors.push(e.message),
  });

  track(sub);

  return { sub, got, errors, oversized };
}

const subscribes = (commands: string[][]) => commands.filter((c) => c[0] === 'PSUBSCRIBE');

describe('the pattern subscriber', () => {
  test('authenticates, selects the db, subscribes, and reads split and joined pmessages', async () => {
    const fake = fakeRedis();
    const { sub, got } = subscriber(fake.url.replace('//', '//ann:pw@') + '/2');

    await sub.psubscribe(['a.*', 'b.?']);
    expect(fake.commands).toEqual([
      ['AUTH', 'ann', 'pw'],
      ['SELECT', '2'],
      ['PSUBSCRIBE', 'a.*', 'b.?'],
    ]);
    const all = bytes(pmessage('a.*', 'a.1', 'one') + pmessage('b.?', 'b.x', 'twö'));

    fake.send(all.subarray(0, 10));
    await Bun.sleep(5);
    fake.send(all.subarray(10, 30));
    await Bun.sleep(5);
    fake.send(all.subarray(30));
    fake.send(bytes(pmessage('a.*', 'a.2', 'x') + pmessage('a.*', 'a.3', 'y')));
    await waitFor(() => got.length === 4);
    expect(got).toEqual([
      ['a.*', 'a.1', 'one'],
      ['b.?', 'b.x', 'twö'],
      ['a.*', 'a.2', 'x'],
      ['a.*', 'a.3', 'y'],
    ]);
  });

  test('a command bigger than the socket takes at once is written whole', async () => {
    const fake = fakeRedis();
    const { sub } = subscriber(fake.url, { timeout: 10_000 });
    const patterns = Array.from({ length: 1000 }, (_, i) => `${'p'.repeat(3000)}.${i}`);

    await sub.psubscribe(patterns);
    expect(subscribes(fake.commands)[0]!.length).toBe(1001);
  });

  test('an error reply rejects: a wrong password, a refused pattern', async () => {
    const wrong = fakeRedis({ AUTH: '-WRONGPASS invalid username-password pair\r\n' });
    const a = subscriber(wrong.url.replace('//', '//u:p@'));

    expect(await a.sub.psubscribe(['a.*']).catch((e: Error) => e.message)).toContain('WRONGPASS');
    const refused = fakeRedis({ PSUBSCRIBE: '-NOPERM no permissions\r\n' });
    const b = subscriber(refused.url);

    expect(await b.sub.psubscribe(['a.*']).catch((e: Error) => e.message)).toContain('NOPERM');
    // A first handshake that fails is reported to the caller, not retried in the background.
    expect([...a.errors, ...b.errors].some((e) => e.includes('reconnecting'))).toBe(false);
  });

  test('a server that accepts but never answers fails psubscribe() within the timeout', async () => {
    const fake = fakeRedis();

    fake.state.mode = 'silent';
    const { sub } = subscriber(fake.url, { timeout: 200 });
    const started = performance.now();

    expect(await sub.psubscribe(['a.*']).catch((e: Error) => e.message)).toContain(
      'no answer to PSUBSCRIBE within 200ms',
    );
    expect(performance.now() - started).toBeLessThan(1000);
    await waitFor(() => fake.connections === 0, 1000, 'the dropped connection');
  });

  test('a host that never accepts fails psubscribe() within the timeout', async () => {
    // A non-routable address: the connect neither succeeds nor fails on its own.
    const { sub } = subscriber('redis://10.255.255.1:6379', { timeout: 200 });
    const started = performance.now();

    expect(await sub.psubscribe(['a.*']).catch((e: Error) => e.message)).toMatch(
      /within 200ms|Could not connect/,
    );
    expect(performance.now() - started).toBeLessThan(1500);
  });

  test('a server gone silent after a drop is retried until it answers again', async () => {
    const fake = fakeRedis();
    const { sub, got } = subscriber(fake.url, { timeout: 150 });

    await sub.psubscribe(['a.*']);
    fake.state.mode = 'silent';
    fake.drop();
    await waitFor(() => subscribes(fake.commands).length >= 3, 5000, 'retries on a silent server');
    fake.state.mode = 'answer';
    await waitFor(() => fake.connections === 1 && subscribes(fake.commands).length >= 4, 5000);
    await Bun.sleep(50);
    fake.send(pmessage('a.*', 'a.b', 'back'));
    await waitFor(() => got.length === 1);
  });

  test('a connection that goes quiet is PINGed, and dropped if the PING gets no answer', async () => {
    const fake = fakeRedis();
    const { sub, errors } = subscriber(fake.url, { timeout: 100, ping: 50 });

    await sub.psubscribe(['a.*']);
    await waitFor(() => fake.commands.some((c) => c[0] === 'PING'), 2000, 'a PING');
    fake.state.mode = 'silent';
    await waitFor(() => errors.some((e) => e.includes('no answer to PING')), 3000);
  });

  test('a refused TLS certificate is the reason given', () => {
    const { sub } = subscriber('rediss://127.0.0.1:1');
    const internals = sub as unknown as {
      socketHandlers(reader: RespReader): {
        handshake(s: unknown, success: boolean, error: Error | null): void;
      };
      reason?: string;
    };

    internals
      .socketHandlers(new RespReader(1024))
      .handshake({}, false, new Error('self-signed certificate'));
    expect(internals.reason).toBe('TLS: self-signed certificate');
  });

  test('TCP keepalive is on', async () => {
    const fake = fakeRedis();
    const probe = await Bun.connect({
      hostname: '127.0.0.1',
      port: fake.port,
      socket: { data() {} },
    });
    const keepAlive = spyOn(Object.getPrototypeOf(probe), 'setKeepAlive');

    probe.end();

    try {
      await subscriber(fake.url, { ping: 1234 }).sub.psubscribe(['a.*']);
      expect(keepAlive).toHaveBeenCalledWith(true, 1234);
    } finally {
      keepAlive.mockRestore();
    }
  });

  test('reconnects back off: 100ms, doubling', async () => {
    const fake = fakeRedis();
    const { sub } = subscriber(fake.url);

    await sub.psubscribe(['a.*']);
    fake.state.mode = 'refuse';
    const before = fake.state.accepted;

    fake.drop();
    await Bun.sleep(1600);
    // 100 + 200 + 400 + 800ms: four tries, not sixteen.
    expect(fake.state.accepted - before).toBeGreaterThanOrEqual(3);
    expect(fake.state.accepted - before).toBeLessThanOrEqual(5);
  });

  test('psubscribe() while reconnecting waits for the reconnect: one connection', async () => {
    const fake = fakeRedis();
    const { sub } = subscriber(fake.url);

    await sub.psubscribe(['a.*']);
    fake.state.mode = 'refuse';
    fake.drop();
    await Bun.sleep(20);
    await sub.psubscribe(['b.*']);
    fake.state.mode = 'answer';
    await waitFor(() => fake.connections === 1, 3000);
    await Bun.sleep(300);
    expect(fake.connections).toBe(1);
    expect(subscribes(fake.commands).at(-1)).toEqual(['PSUBSCRIBE', 'a.*', 'b.*']);
  });

  test('a message over maxBytes is skipped and reported; the connection stays', async () => {
    const fake = fakeRedis();
    const { sub, got, oversized, errors } = subscriber(fake.url, { maxBytes: 200 });

    await sub.psubscribe(['a.*']);
    fake.send(pmessage('a.*', 'a.big', 'x'.repeat(1000)) + pmessage('a.*', 'a.ok', 'small'));
    await waitFor(() => got.length === 1);
    expect(got).toEqual([['a.*', 'a.ok', 'small']]);
    expect(oversized).toEqual([['a.big', 1000]]);
    expect(errors).toEqual([]);
    expect(fake.connections).toBe(1);
  });

  test('a message handler that throws is reported; the connection stays', async () => {
    const fake = fakeRedis();
    const errors: string[] = [];
    const sub = track(
      new RespPatternSubscriber(
        fake.url,
        undefined,
        () => {
          throw new Error('boom');
        },
        { maxBytes: 1024, timeout: 1000, onError: (e) => void errors.push(e.message) },
      ),
    );

    await sub.psubscribe(['a.*']);
    fake.send(pmessage('a.*', 'a.b', 'x'));
    await waitFor(() => errors.length === 1);
    expect(errors[0]).toContain('boom');
    expect(fake.connections).toBe(1);
  });

  test('punsubscribe() unsubscribes every pattern, bounded by the timeout', async () => {
    const fake = fakeRedis();
    const { sub } = subscriber(fake.url, { timeout: 150 });

    await sub.psubscribe(['a.*', 'b.*']);
    await sub.punsubscribe();
    expect(fake.commands.at(-1)).toEqual(['PUNSUBSCRIBE', 'a.*', 'b.*']);
    await sub.psubscribe(['c.*']);
    fake.state.mode = 'silent';
    const started = performance.now();

    await sub.punsubscribe();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test('close() ends the connection at once and stops reconnecting', async () => {
    const fake = fakeRedis();
    const { sub } = subscriber(fake.url);

    await sub.psubscribe(['a.*']);
    await sub.close();
    await waitFor(() => fake.connections === 0, 500, 'the closed connection');
    const fake2 = fakeRedis();
    const two = subscriber(fake2.url);

    await two.sub.psubscribe(['a.*']);
    fake2.state.mode = 'refuse';
    fake2.drop();
    await Bun.sleep(20);
    await two.sub.close();
    // No retry left pending to hold the process open.
    expect((two.sub as unknown as { retryTimer?: unknown }).retryTimer).toBeUndefined();
    const accepted = fake2.state.accepted;

    await Bun.sleep(400);
    expect(fake2.state.accepted).toBe(accepted);
  });

  test('close() during a connect ends it at once', async () => {
    const fake = fakeRedis();

    fake.state.mode = 'silent';
    const { sub } = subscriber(fake.url, { timeout: 5000 });
    const subscribing = sub.psubscribe(['a.*']).catch((e: Error) => e.message);

    await waitFor(() => fake.connections === 1);
    const started = performance.now();

    await sub.close();
    expect(await subscribing).toContain('closed');
    expect(performance.now() - started).toBeLessThan(500);
  });
});
