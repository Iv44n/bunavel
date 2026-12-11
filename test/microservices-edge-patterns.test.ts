// Patterns at their edges, over every transport: key orders, nesting, unicode, strings that
// look like JSON, characters a Redis channel or a frame might choke on, and one pattern
// shared by a message and an event handler.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  EventPattern,
  MessagePattern,
  Transport,
  type RpcContext,
} from 'bunavel/microservices';
import {
  closeEdge,
  isBroker,
  newTarget,
  outcome,
  p,
  RMQ_URL,
  startOver,
  track,
  TRANSPORTS,
  waitFor,
} from './fixtures/microservices-edge';
import { captureLogs } from './fixtures/microservices-helpers';

afterEach(closeEdge);

/** Strings a Redis channel, a RESP frame or a TCP frame header might mishandle. */
const SPECIAL = [
  'with space',
  'glob*?[ab]',
  'line\nbreak\r\nresp',
  'quote"back\\slash',
  'nul\u0000byte',
  '#5#{}',
  '日本語🚀é',
  'x'.repeat(8 * 1024),
].map(p);

/** String patterns JSON.parse would turn into another route: they are tried as they are first. */
const JSONISH = ['1e3', '1.0', '-0', '{ "spaced": true }', '"quoted"', 'null', ' 7'];

// A NATS subject can't hold whitespace (the client refuses it) or a NUL, and must fit the
// server's 4 KiB control line (it drops the connection otherwise): those cases are left out.
const natsSubject = (s: string) => !/\s/.test(s) && !s.includes('\u0000') && s.length < 1024;
const NATS_SPECIAL = SPECIAL.filter(natsSubject);
const NATS_JSONISH = JSONISH.filter(natsSubject);

const events: unknown[] = [];
const messages: unknown[] = [];

@Controller()
class Patterns {
  @MessagePattern({ cmd: p('order'), role: 'math', v: 1 })
  ordered(data: unknown) {
    return { ordered: data };
  }
  @MessagePattern({ z: { y: 1, x: [2, { b: 1, a: 0 }] }, a: p('nested') })
  nested() {
    return 'nested';
  }
  @MessagePattern({ é: 1, b: 2, Z: 3, a: p('unicode-keys'), 日: 5 })
  unicodeKeys() {
    return 'unicode-keys';
  }
  @MessagePattern({ list: [1, 2], id: p('array') })
  array() {
    return 'array';
  }
  @MessagePattern(p('both'))
  bothMessage(data: unknown) {
    messages.push(data);

    return { message: data };
  }
  @EventPattern(p('both'))
  bothEvent(data: unknown) {
    events.push(data);
  }
}
@Controller()
class Special {
  @MessagePattern([...SPECIAL, ...JSONISH])
  special(_data: unknown, _t: unknown, ctx: RpcContext) {
    return ctx.pattern;
  }
}
@Controller()
class NatsSpecial {
  @MessagePattern([...NATS_SPECIAL, ...NATS_JSONISH])
  special(_data: unknown, _t: unknown, ctx: RpcContext) {
    return ctx.pattern;
  }
}
@Module({ controllers: [Patterns, Special] })
class PatternsModule {}
@Module({ controllers: [Patterns, NatsSpecial] })
class NatsPatternsModule {}

describe.each(TRANSPORTS)('%s', (transport) => {
  const root = transport === 'NATS' ? NatsPatternsModule : PatternsModule;
  const special = transport === 'NATS' ? NATS_SPECIAL : SPECIAL;
  const jsonish = transport === 'NATS' ? NATS_JSONISH : JSONISH;

  test('object patterns match in any key order, nested too; arrays keep their order', async () => {
    const { client } = await startOver(transport, root);
    const c = client(3000);
    const orders = [
      { cmd: p('order'), role: 'math', v: 1 },
      { v: 1, role: 'math', cmd: p('order') },
      { role: 'math', v: 1, cmd: p('order') },
    ];

    for (const pattern of orders) expect(await c.send(pattern, 1)).toEqual({ ordered: 1 });

    expect(await c.send({ a: p('nested'), z: { x: [2, { a: 0, b: 1 }], y: 1 } }, 0)).toBe('nested');
    // Non-ASCII keys sort after ASCII ones, in UTF-16 code unit order.
    expect(await c.send({ 日: 5, Z: 3, é: 1, a: p('unicode-keys'), b: 2 }, 0)).toBe('unicode-keys');
    expect(await c.send({ id: p('array'), list: [1, 2] }, 0)).toBe('array');

    // Over Redis and NATS nobody listens on the other channel: no handler's reply comes.
    if (isBroker(transport)) return;

    expect(await outcome(() => c.send({ id: p('array'), list: [2, 1] }, 0))).toEqual({
      rpc: 'There is no matching message handler defined in the remote service.',
    });
  });

  test('channel and frame metacharacters, unicode and an 8 KiB pattern route as they are', async () => {
    const { client } = await startOver(transport, root);
    const c = client(3000);

    for (const pattern of special) expect(await c.send(pattern, null)).toBe(pattern);
  });

  test('a string pattern that parses as JSON reaches its own handler', async () => {
    const { client, logs } = await startOver(transport, root);
    const c = client(3000);
    const got: Record<string, unknown> = {};

    for (const pattern of jsonish) got[pattern] = await outcome(() => c.send(pattern, null));

    expect(got).toEqual(Object.fromEntries(jsonish.map((s) => [s, { ok: s }])));
    // Matched, not answered by luck: no transport took them for messages without a handler.
    expect([...logs.warnings, ...logs.errors.map((e) => e.message)]).toEqual([]);
  });

  test('a pattern with a message and an event handler: send runs one, emit the other', async () => {
    const { client } = await startOver(transport, root);
    const c = client(3000);

    events.length = 0;
    messages.length = 0;
    expect(await c.send(p('both'), 'request')).toEqual({ message: 'request' });
    await c.emit(p('both'), 'event');
    await waitFor(() => events.length === 1);
    // Each kind of packet reaches its own kind of handler, whatever the registration order.
    expect({ events, messages }).toEqual({ events: ['event'], messages: ['request'] });
  });
});

describe.skipIf(!RMQ_URL)('RMQ with acks', () => {
  test('a JSON-like string pattern is acked as handled, not nacked as unknown', async () => {
    const queue = newTarget().queue;
    const app = await Bunavel.createMicroservice(PatternsModule, {
      transport: Transport.RMQ,
      options: { urls: [RMQ_URL!], queue, noAck: false },
    });
    const logs = captureLogs();

    app.logger = logs.logger;
    track(app);
    await app.listen();
    const c = track(
      createClient({
        transport: Transport.RMQ,
        options: { urls: [RMQ_URL!], queue },
        timeout: 3000,
      }),
    );

    for (const pattern of JSONISH) expect(await c.send(pattern, null)).toBe(pattern);

    expect(logs.warnings).toEqual([]);
  });
});
