// A Redis of its own, killed and restarted under a streamed reply: the caller gets a clear
// RpcConnectionError instead of a stream that silently stalls, and both sides recover.
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import { createClient, MessagePattern, RpcConnectionError, Transport } from 'bunavel/microservices';
import { closeEdge, freePort, p, track, waitFor } from './fixtures/microservices-edge';
import { captureLogs } from './fixtures/microservices-helpers';

afterEach(closeEdge);

// A local redis-server binary, not a service URL: CI's Redis runs in a container this test
// can't kill and restart, so it skips there (and wherever the binary is missing) even under
// TEST_REQUIRE_SERVICES.
const redisServer = Bun.which('redis-server');

/** A redis-server on `port`, ready to take commands. */
async function startRedis(port: number) {
  const child = Bun.spawn(
    [redisServer!, '--port', `${port}`, '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no'],
    { stdout: 'ignore', stderr: 'ignore' },
  );

  track({ close: async () => void child.kill('SIGKILL') });
  const url = `redis://127.0.0.1:${port}`;

  for (let i = 0; i < 200; i++) {
    const probe = new RedisClient(url, { autoReconnect: false, connectionTimeout: 200 });
    const up = await probe.ping().then(
      () => true,
      () => false,
    );

    probe.close();

    if (up) return child;

    await Bun.sleep(25);
  }

  throw new Error('redis-server did not start');
}

const life = { finished: 0, echoes: new Map<unknown, number>() };

@Controller()
class Ticker {
  @MessagePattern(p('ticks'))
  async *ticks() {
    try {
      for (let i = 0; ; i++) {
        yield i;
        await Bun.sleep(5);
      }
    } finally {
      life.finished++;
    }
  }
  @MessagePattern(p('echo'))
  echo(data: unknown) {
    life.echoes.set(data, (life.echoes.get(data) ?? 0) + 1);

    return data;
  }
}
@Module({ controllers: [Ticker] })
class TickerModule {}

describe.skipIf(!redisServer)('Redis restarted under a stream', () => {
  test('the stream fails with RpcConnectionError; the next request is answered', async () => {
    const port = freePort();
    const url = `redis://127.0.0.1:${port}`;
    let redis = await startRedis(port);
    const app = await Bunavel.createMicroservice(TickerModule, {
      transport: Transport.REDIS,
      options: { url },
      // The endless generator only stops when close() gives up on it.
      drainTimeout: 50,
    });

    app.logger = captureLogs().logger;
    track(app);
    await app.listen();
    const client = track(
      createClient({ transport: Transport.REDIS, options: { url }, timeout: 10_000 }),
    );

    const seen: number[] = [];
    const consumed = (async () => {
      try {
        for await (const n of client.send<number>(p('ticks'), null)) seen.push(n);
      } catch (error) {
        return error;
      }
    })();

    await waitFor(() => seen.length >= 3);
    redis.kill('SIGKILL');
    await redis.exited;
    await waitFor(() => !client.connected);
    redis = await startRedis(port);

    const error = await consumed;

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect((error as Error).message).toBe(
      'The Redis connection was lost; the reply may have been missed',
    );
    // Answered whether or not the server has resubscribed yet: a request nobody received is
    // published again.
    expect(await client.send(p('echo'), 'after restart')).toBe('after restart');
    await app.close();
    await waitFor(() => life.finished === 1, 3000, 'the generator to stop after close()');
  }, 20_000);

  // The client and the server reconnect independently: a request queued during the outage
  // can be published before the server has resubscribed, to nobody. PUBLISH counts the
  // receivers, so the client publishes it again until a server has it.
  test('a request made during an outage is answered after the restart, every time', async () => {
    const port = freePort();
    const url = `redis://127.0.0.1:${port}`;
    let redis = await startRedis(port);
    const app = await Bunavel.createMicroservice(TickerModule, {
      transport: Transport.REDIS,
      options: { url },
    });

    app.logger = captureLogs().logger;
    track(app);
    await app.listen();
    const client = track(
      createClient({ transport: Transport.REDIS, options: { url }, timeout: 4000 }),
    );

    life.echoes.clear();
    expect(await client.send(p('echo'), 'warm')).toBe('warm');

    for (let round = 0; round < 12; round++) {
      redis.kill('SIGKILL');
      await redis.exited;
      await waitFor(() => !client.connected);
      const during = client.send(p('echo'), round).toPromise();

      redis = await startRedis(port);
      expect(await during).toBe(round);
    }

    // Each request ran once, however many times it was published.
    await Bun.sleep(100);
    expect([...life.echoes.values()].every((n) => n === 1)).toBe(true);
    expect(life.echoes.size).toBe(13);
  }, 60_000);
});
