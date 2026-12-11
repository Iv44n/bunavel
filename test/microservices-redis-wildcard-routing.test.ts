/**
 * How a wildcard Redis server routes what Redis delivers once per matching pattern
 * (TEST_REDIS_URL): overlapping patterns answer a request once, deterministically; events
 * run every matching event handler once; its own replies, control channels and oversized
 * messages are kept out of the handlers.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  EventPattern,
  MessagePattern,
  RpcException,
  Transport,
} from 'bunavel/microservices';
import { RedisWildcardRouter } from '../packages/microservices/src/transports/redis/redis-wildcards';
import { closeEdge, track, waitFor } from './fixtures/microservices-edge';
import { captureLogs } from './fixtures/microservices-helpers';

afterEach(closeEdge);

const REDIS_URL = process.env.TEST_REDIS_URL;
const ns = `route${crypto.randomUUID().slice(0, 8)}`;
const P = (name: string) => `${ns}.${name}`;
const seen = { events: [] as string[], answers: [] as string[] };
const reset = () => Object.assign(seen, { events: [], answers: [] });

@Controller()
class Overlaps {
  // Two message patterns matching `o.a.*` channels: the first declared answers.
  @MessagePattern(P('o.*'))
  wide() {
    seen.answers.push('o.*');

    return 'o.*';
  }
  @MessagePattern(P('o.a.*'))
  narrow() {
    seen.answers.push('o.a.*');

    return 'o.a.*';
  }
  // An event-only pattern over a channel with a message handler of its own.
  @EventPattern(P('e.*'))
  watched(data: unknown) {
    seen.events.push(`e.*:${JSON.stringify(data)}`);
  }
  @MessagePattern(P('e.q'))
  exact() {
    seen.answers.push('e.q');

    return 'e.q';
  }
  // Two event-only patterns, and nothing answering their requests.
  @EventPattern(P('v.*'))
  first(data: unknown) {
    seen.events.push(`v.*:${JSON.stringify(data)}`);
  }
  @EventPattern(P('v.?'))
  second(data: unknown) {
    seen.events.push(`v.?:${JSON.stringify(data)}`);
  }
  // A non-ASCII range, which Redis builds read differently, declared before a plain glob.
  @MessagePattern(P('h.[a-é]'))
  ranged() {
    seen.answers.push('h.[a-é]');

    return 'answered';
  }
  @MessagePattern(P('h.*'))
  plain() {
    seen.answers.push('h.*');

    return 'answered';
  }
  // Matches every server's control channel.
  @EventPattern('bunavel.control.*')
  control(data: unknown) {
    seen.events.push(`control:${JSON.stringify(data)}`);
  }
}
@Module({ controllers: [Overlaps] })
class OverlapsModule {}

async function start(extra: object = {}) {
  const app = await Bunavel.createMicroservice(OverlapsModule, {
    transport: Transport.REDIS,
    options: { url: REDIS_URL, wildcards: true, ...extra },
  });
  const logs = captureLogs();

  app.logger = logs.logger;
  track(app);
  await app.listen();
  const client = track(
    createClient({ transport: Transport.REDIS, options: { url: REDIS_URL }, timeout: 2000 }),
  );
  const raw = new RedisClient(REDIS_URL!);

  track({ close: async () => raw.close() });

  return { app, logs, client, raw };
}

describe.skipIf(!REDIS_URL)('a wildcard Redis server with overlapping patterns', () => {
  test('two message patterns: the first declared answers, once, every time', async () => {
    const { client, logs } = await start();

    reset();

    for (let i = 0; i < 20; i++) expect(await client.send(P('o.a.b'), i)).toBe('o.*');

    await Bun.sleep(100);
    expect(seen.answers).toEqual(Array(20).fill('o.*'));
    expect(logs.warnings).toEqual([]);
  });

  test('a channel’s own handler answers; an event-only pattern over it gets an event', async () => {
    const { client, logs } = await start();

    reset();

    for (let i = 0; i < 20; i++) expect(await client.send(P('e.q'), i)).toBe('e.q');

    await waitFor(() => seen.events.length === 20);
    expect(seen.answers).toEqual(Array(20).fill('e.q'));
    expect(seen.events.toSorted()).toEqual(
      Array.from({ length: 20 }, (_, i) => `e.*:${i}`).toSorted(),
    );
    expect(logs.warnings).toEqual([]);
  });

  test('a request only event patterns match: each runs it as an event, and one answers no handler', async () => {
    const { client } = await start();

    reset();
    const error = await client.send(P('v.x'), 'r').catch((e: unknown) => e);

    expect((error as RpcException).getError()).toBe(
      'There is no matching message handler defined in the remote service.',
    );
    await waitFor(() => seen.events.length === 2);
    expect(seen.events.toSorted()).toEqual(['v.*:"r"', 'v.?:"r"']);
  });

  test('an event runs every matching event handler once', async () => {
    const { client } = await start();

    reset();
    await client.emit(P('v.y'), 'ev');
    await waitFor(() => seen.events.length === 2);
    await Bun.sleep(50);
    expect(seen.events.toSorted()).toEqual(['v.*:"ev"', 'v.?:"ev"']);
  });

  test('a request a non-ASCII range may or may not take is answered, once', async () => {
    const { client, logs } = await start();

    reset();
    expect(await client.send(P('h.x'), 1)).toBe('answered');
    await Bun.sleep(100);
    expect(seen.answers.length).toBe(1);
    // A second delivery (where this Redis's range takes `x`) is dropped, expected: no warning.
    expect(logs.warnings).toEqual([]);
  });

  test('its own replies, which its patterns also match, never reach a handler', async () => {
    const { client, logs } = await start();

    // `o.*` matches `o.x.reply`, where this server answers `o.x`.
    expect(await client.send(P('o.x'), 1)).toBe('o.*');
    await Bun.sleep(100);
    expect(logs.warnings).toEqual([]);
  });

  test('a control channel a pattern matches is not routed to it', async () => {
    const { raw } = await start();

    reset();
    await raw.publish(
      `bunavel.control.${crypto.randomUUID()}`,
      JSON.stringify({ pattern: 'x', data: 1 }),
    );
    await Bun.sleep(100);
    expect(seen.events).toEqual([]);
  });

  test('oversized messages are warned about on 1000 channels at most, then once more', async () => {
    const { client, raw, logs } = await start({ maxBufferSize: 1024 });
    const big = 'x'.repeat(2000);

    for (let i = 0; i < 1003; i += 100)
      await Promise.all(
        Array.from({ length: Math.min(100, 1003 - i) }, (_, k) =>
          raw.publish(P(`o.big${i + k}`), big),
        ),
      );

    expect(await client.send(P('o.after'), 1)).toBe('o.*');
    const skipped = logs.warnings.filter((w) => w.includes('maxBufferSize'));

    expect(skipped.length).toBe(1001);
    expect(skipped.at(-1)).toContain('on more than 1000 channels; no more warnings');
  });

  test('a message over maxBufferSize is skipped and logged once; the server goes on', async () => {
    const { client, raw, logs } = await start({ maxBufferSize: 1024 });
    const big = JSON.stringify({ pattern: P('o.big'), data: 'x'.repeat(5000), id: 'big' });

    await raw.publish(P('o.big'), big);
    await raw.publish(P('o.big'), big);
    expect(await client.send(P('o.after'), 1)).toBe('o.*');
    const skipped = logs.warnings.filter((w) => w.includes('over maxBufferSize'));

    expect(skipped).toEqual([
      `REDIS: skipped a message of ${big.length} bytes on "${P('o.big')}": over maxBufferSize`,
    ]);
  });
});

describe('RedisWildcardRouter', () => {
  const router = (routes: string[], messages: string[], cacheSize?: number) =>
    new RedisWildcardRouter(routes, (r) => messages.includes(r), 1024, cacheSize);
  const request = { pattern: 'a.b.c', data: 1, id: 'r1' };

  test('a message handler answers before an event-only pattern declared first', () => {
    const r = router(['a.*', 'a.b.*'], ['a.b.*']);

    expect(r.decide('a.*', 'a.b.c', request)).toEqual({
      kind: 'dispatch',
      packets: [{ pattern: 'a.*', data: 1 }],
    });
    expect(r.decide('a.b.*', 'a.b.c', request)).toEqual({
      kind: 'dispatch',
      packets: [{ ...request, pattern: 'a.b.*' }],
    });
  });

  test('a ControlPacket is passed on as it is', () => {
    const control = { id: 'r1', credit: 64 };

    expect(router(['a.*'], ['a.*']).decide('a.*', 'a.b', control)).toEqual({
      kind: 'dispatch',
      packets: [control],
    });
  });

  test('a pattern Redis delivered through answers, even if the matcher says it doesn’t match', () => {
    // `z` can't match `a.b`: as if the matcher were wrong about this channel.
    const r = router(['z', 'a.*'], ['z', 'a.*']);

    expect(r.decide('z', 'a.b', { ...request, pattern: 'a.b' })).toEqual({
      kind: 'dispatch',
      packets: [{ ...request, pattern: 'z' }],
    });
  });

  test('where Redis builds disagree (a non-ASCII range), every message pattern it delivers through answers', () => {
    const r = router(['h.[a-é]', 'h.*'], ['h.[a-é]', 'h.*']);
    const req = { pattern: 'h.x', data: 1, id: 'h1' };

    expect(r.decide('h.*', 'h.x', req)).toEqual({
      kind: 'dispatch',
      packets: [{ ...req, pattern: 'h.*' }],
      uncertain: true,
    });
    // Delivered through it on a Redis where the range takes `x`: it answers too.
    expect(r.decide('h.[a-é]', 'h.x', req)).toEqual({
      kind: 'dispatch',
      packets: [{ ...req, pattern: 'h.[a-é]' }],
      uncertain: true,
    });
  });

  test('an event-only pattern doesn’t answer "no handler" where a message pattern may take it', () => {
    const r = router(['e.*', 'e.[a-é]'], ['e.[a-é]']);
    const req = { pattern: 'e.A', data: 1, id: 'e1' };

    // Only the event: whether `e.[a-é]` takes `A` depends on the Redis build.
    expect(r.decide('e.*', 'e.A', req)).toEqual({
      kind: 'dispatch',
      packets: [{ pattern: 'e.*', data: 1 }],
      uncertain: true,
    });
    expect(r.decide('e.[a-é]', 'e.A', req)).toEqual({
      kind: 'dispatch',
      packets: [{ ...req, pattern: 'e.[a-é]' }],
      uncertain: true,
    });
  });

  test('the channels whose answering pattern is kept are bounded', () => {
    const r = router(['a.*'], ['a.*'], 3);

    for (let i = 0; i < 10; i++) r.decide('a.*', `a.${i}`, { ...request, id: String(i) });

    const kept = (r as unknown as { answerers: Map<string, unknown> }).answerers;

    expect(kept.size).toBeLessThanOrEqual(3);
  });
});
