// Timeouts and abort signals at their edges, over every transport, and a child process
// proving no request leaves a timer or socket behind.
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Controller, Module } from 'bunavel';
import { MessagePattern, RpcTimeoutError } from 'bunavel/microservices';
import {
  closeEdge,
  CORE_TRANSPORTS,
  gate,
  outcome,
  p,
  REDIS_URL,
  startOver,
  TRANSPORTS,
  waitFor,
} from './fixtures/microservices-edge';

afterEach(closeEdge);

let calls = 0;
let hold = gate();

@Controller()
class Timed {
  @MessagePattern(p('held'))
  async held(data: unknown) {
    calls++;
    await hold.promise;

    return data;
  }
  @MessagePattern(p('echo'))
  echo(data: unknown) {
    calls++;

    return data;
  }
  @MessagePattern(p('stream'))
  async *stream() {
    yield 1;
    await hold.promise;
    yield 2;
  }
}
@Module({ controllers: [Timed] })
class TimedModule {}

describe.each(TRANSPORTS)('%s', (transport) => {
  test('a timeout of 0, a negative one, NaN, Infinity or past 2^31-1 ms means no timeout', async () => {
    const { client } = await startOver(transport, TimedModule);
    const c = client();
    // Past 2^31-1, setTimeout would fire after 1ms: such a timeout must not become one.
    const timeouts = [0, -1, Number.NaN, Infinity, 2 ** 31];

    hold = gate();
    calls = 0;
    const replies = timeouts.map((timeout, i) => c.send(p('held'), i, { timeout }).toPromise());

    await waitFor(() => calls === timeouts.length);
    // Every handler is running and none of the requests has failed: let them reply.
    await Bun.sleep(20);
    hold.open();
    expect(await Promise.all(replies)).toEqual([0, 1, 2, 3, 4]);
  });

  test('a 1ms timeout rejects with RpcTimeoutError naming the pattern; a late reply is dropped', async () => {
    const { client } = await startOver(transport, TimedModule);
    const c = client();

    hold = gate();
    const error = await c.send(p('held'), 'late', { timeout: 1 }).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(RpcTimeoutError);
    expect((error as RpcTimeoutError).pattern).toBe(p('held'));
    hold.open();
    // The late reply arrives on the same client and is ignored; the next request is fine.
    expect(await c.send(p('echo'), 'next')).toBe('next');
  });

  test('an already aborted signal rejects with its reason and sends nothing', async () => {
    const { client } = await startOver(transport, TimedModule);
    const c = client(1000);

    calls = 0;
    const reason = new Error('caller gave up');

    expect(
      await outcome(() => c.send(p('echo'), 1, { signal: AbortSignal.abort(reason) })),
    ).toEqual({
      error: 'Error',
      message: 'caller gave up',
    });
    expect(await outcome(() => c.send(p('echo'), 1, { signal: AbortSignal.abort() }))).toEqual({
      error: 'AbortError',
      message: 'The operation was aborted.',
    });
    expect(await c.send(p('echo'), 'sent')).toBe('sent');
    expect(calls).toBe(1);
  });

  test('aborting after the reply changes nothing; aborting mid-stream ends the iteration', async () => {
    const { client } = await startOver(transport, TimedModule);
    const c = client(3000);
    const done = new AbortController();
    const reply = c.send(p('echo'), 'kept', { signal: done.signal });

    expect(await reply).toBe('kept');
    done.abort();
    expect(await reply).toBe('kept');

    hold = gate();
    const mid = new AbortController();
    const seen: unknown[] = [];
    let ended: unknown;

    try {
      for await (const v of c.send(p('stream'), null, { signal: mid.signal })) {
        seen.push(v);
        mid.abort(new Error('stop'));
      }
    } catch (error) {
      ended = (error as Error).message;
    }

    hold.open();
    expect({ seen, ended }).toEqual({ seen: [1], ended: 'stop' });
  });
});

describe('no timer or socket left behind', () => {
  const fixture = join(import.meta.dir, 'fixtures', 'microservices-edge-exit.ts');

  test.each(CORE_TRANSPORTS)(
    '%s: the process exits once the app and client are closed',
    async (transport) => {
      const started = Date.now();
      const child = Bun.spawn([process.execPath, fixture, transport], {
        env: { ...process.env, TEST_REDIS_URL: REDIS_URL ?? '' },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);

      expect(err).toBe('');
      expect(code).toBe(0);
      expect(out.trim()).toBe(
        `DONE ${JSON.stringify(['ok', 'RpcTimeoutError', 'TimeoutError', 'AbortError', 'TypeError', 'RpcConnectionError'])}`,
      );
      // A leaked request timer would hold the process for its 30s default.
      expect(Date.now() - started).toBeLessThan(10_000);
    },
    15_000,
  );
});
