/**
 * MQTT routing: wildcards, overlapping filters, own replies, shared subscriptions, and
 * topics too long to reply on. Needs TEST_MQTT_URL.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import { EventPattern, MessagePattern, MqttContext } from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  MQTT_URL,
  closeOpened,
  collect,
  mqttClient,
  namespace,
  raw,
  startMqtt,
} from './fixtures/mqtt-helpers';

const { ns, t } = namespace('mr');
const calls: string[] = [];
const events: unknown[] = [];

@Controller()
class Routes {
  @MessagePattern(t('echo'))
  echo(n: unknown) {
    calls.push('echo');

    return n;
  }
  @MessagePattern(t('dev/+/state'))
  device(_: unknown, ctx: MqttContext) {
    calls.push('+');

    return `+:${ctx.getTopic()}`;
  }
  @MessagePattern(t('dev/7/state'))
  seven() {
    calls.push('exact');

    return 'exact';
  }
  @MessagePattern(t('dev/#'))
  anyDevice() {
    calls.push('#');

    return '#';
  }
  @MessagePattern(t('tree/#'))
  tree(_: unknown, ctx: MqttContext) {
    calls.push('tree');

    return `#:${ctx.getTopic()}`;
  }
  @EventPattern(t('e/#'))
  anyE(data: unknown) {
    calls.push('e#');
    events.push(data);
  }
  @MessagePattern(t('e/+/get'))
  get() {
    calls.push('get');

    return 'get';
  }
  @EventPattern(t('sensors/+/temp'))
  temp(data: unknown, ctx: MqttContext) {
    events.push([ctx.getTopic(), data]);
  }
  @MessagePattern({ cmd: t('obj') })
  obj() {
    calls.push('obj');

    return 'obj';
  }
  // Matches `{"cmd": "<ns>/obj"}` however it is written (its levels split at the '/').
  @MessagePattern('+/obj"}')
  objText() {
    calls.push('objText');

    return 'objText';
  }
  @MessagePattern(t('long/#'))
  long() {
    calls.push('long');

    return 'long';
  }
}
@Module({ controllers: [Routes] })
class RoutesModule {}

afterEach(closeOpened);

describe.skipIf(!MQTT_URL)('MQTT routing', () => {
  for (const protocolVersion of [4, 5] as const)
    test(`overlapping filters run one handler once, with one reply (MQTT ${protocolVersion === 5 ? '5' : '3.1.1'})`, async () => {
      await startMqtt(RoutesModule, { protocolVersion });
      const peer = await raw();
      const replies = await collect(peer, `${t('dev/7/state')}/reply`);

      calls.length = 0;
      // dev/+/state, dev/7/state and dev/# all match: the exact pattern answers, once.
      await peer.publishAsync(t('dev/7/state'), JSON.stringify({ pattern: 'x', data: 1, id: 'a' }));
      await until(() => replies.length === 1);
      await Bun.sleep(100);
      expect(calls).toEqual(['exact']);
      expect(replies.length).toBe(1);
      const client = mqttClient();

      calls.length = 0;
      expect(await client.send(t('dev/3/state'), null)).toBe(`+:${t('dev/3/state')}`);
      expect(await client.send(t('dev/3'), null)).toBe('#');
      await Bun.sleep(50);
      expect(calls).toEqual(['+', '#']);
    });

  test('an id two requests share runs twice on a topic one filter matches (MQTT 3.1.1)', async () => {
    await startMqtt(RoutesModule, { protocolVersion: 4 });
    const peer = await raw();
    const replies = await collect(peer, `${t('echo')}/reply`);

    calls.length = 0;
    // Ids are only unique per client: two of them may both send id 1.
    await peer.publishAsync(t('echo'), JSON.stringify({ pattern: 'x', data: 1, id: 1 }));
    await Bun.sleep(100);
    await peer.publishAsync(t('echo'), JSON.stringify({ pattern: 'x', data: 2, id: 1 }));
    await until(() => replies.length === 2);
    expect(calls).toEqual(['echo', 'echo']);
    expect(replies.map((r) => (r.value as { response: unknown }).response)).toEqual([1, 2]);
  });

  test('an event on overlapping MQTT 5 subscriptions runs once', async () => {
    await startMqtt(RoutesModule, { protocolVersion: 5 });
    const client = mqttClient();

    calls.length = 0;
    // e/# and e/+/get both match: the event goes to e/# alone.
    await client.emit(t('e/1/get'), 'ev');
    await until(() => calls.length >= 1);
    await Bun.sleep(100);
    expect(calls).toEqual(['e#']);
  });

  test('a request goes to a filter with a message handler, before an event-only one', async () => {
    await startMqtt(RoutesModule);
    const client = mqttClient(undefined, 1500);

    calls.length = 0;
    // e/# (an event handler) comes first, but e/+/get answers requests.
    expect(await client.send(t('e/1/get'), 1)).toBe('get');
  });

  test('wildcards: + and #, the parent level, and the actual topic in the context', async () => {
    const { logs } = await startMqtt(RoutesModule);
    const client = mqttClient();

    expect(await client.send(t('tree/a/b/c'), null)).toBe(`#:${t('tree/a/b/c')}`);
    // `#` also matches the parent level.
    expect(await client.send(t('tree'), null)).toBe(`#:${t('tree')}`);
    events.length = 0;
    await client.emit(t('sensors/9/temp'), 21.5);
    await until(() => events.length === 1);
    expect(events).toEqual([[t('sensors/9/temp'), 21.5]]);
    expect(logs.errors).toEqual([]);
    expect(logs.warnings).toEqual([]);
  });

  test('a # filter matching its own reply topics does not run the handler again', async () => {
    await startMqtt(RoutesModule);
    const client = mqttClient();

    calls.length = 0;
    // The reply goes to tree/x/reply, which tree/# matches too.
    expect(await client.send(t('tree/x'), null)).toBe(`#:${t('tree/x')}`);
    await Bun.sleep(150);
    expect(calls).toEqual(['tree']);
  });

  test('an object topic written another way reaches its object pattern', async () => {
    await startMqtt(RoutesModule);
    const peer = await raw();
    // Not the route's own text (a space): the broker delivers it through +/obj"} alone,
    // and the topic, decoded, is the object pattern's route.
    const topic = `{"cmd": "${t('obj')}"}`;
    const replies = await collect(peer, `${topic}/reply`);

    calls.length = 0;
    await peer.publishAsync(topic, JSON.stringify({ pattern: 'x', data: 1, id: 'o' }));
    await until(() => replies.length === 1);
    expect(replies[0]!.value).toEqual({ response: 'obj', isDisposed: true, id: 'o' });
    expect(calls).toEqual(['obj']);
  });

  test('a request whose reply topic would be too long is dropped before its handler runs', async () => {
    const { logs } = await startMqtt(RoutesModule);
    const peer = await raw();

    calls.length = 0;
    const prefix = `${t('long')}/`;
    // 65535 bytes: a valid topic, but `<topic>/reply` wouldn't be.
    const topic = prefix + 'x'.repeat(65535 - Buffer.byteLength(prefix));

    await peer.publishAsync(topic, JSON.stringify({ pattern: 'x', data: 1, id: 'L' }));
    await until(() => logs.warnings.length === 1);
    expect(logs.warnings[0]).toContain('65535 bytes');
    expect(calls).toEqual([]);
  });

  test('$share groups: two servers share the messages, none twice', async () => {
    const seen: Array<[string, number]> = [];

    const make = (tag: string) => {
      @Controller()
      class Worker {
        @MessagePattern(`$share/${ns}/${t('job')}`)
        job(n: number) {
          seen.push([tag, n]);

          return tag;
        }
      }
      @Module({ controllers: [Worker] })
      class WorkerModule {}

      return WorkerModule;
    };

    await startMqtt(make('a'));
    await startMqtt(make('b'));
    const client = mqttClient();
    const replies = await Promise.all(
      Array.from({ length: 50 }, (_, i) => client.send<string>(t('job'), i).toPromise()),
    );

    await Bun.sleep(50);
    expect(seen.map(([, n]) => n).sort((x, y) => x - y)).toEqual(
      Array.from({ length: 50 }, (_, i) => i),
    );
    expect(new Set(replies).size).toBe(2);
  });
});
