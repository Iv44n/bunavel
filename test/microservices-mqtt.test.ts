/**
 * The MQTT transport against a real broker. Needs TEST_MQTT_URL (an MQTT 5 broker that
 * allows anonymous clients, e.g. eclipse-mosquitto with `allow_anonymous true`).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module, type Application } from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  EventPattern,
  MessagePattern,
  MqttContext,
  MqttRecord,
  MqttRecordBuilder,
  RpcConnectionError,
  RpcException,
  Transport,
  type MqttTransportOptions,
} from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  MQTT_URL,
  closeOpened,
  collect,
  errorOf,
  mqttClient,
  namespace,
  raw,
  startMqtt as start,
  track,
} from './fixtures/mqtt-helpers';

const { t } = namespace('mq');
const events: unknown[] = [];

@Controller()
class Svc {
  @MessagePattern(t('sum'))
  sum(data: number[], ctx: MqttContext) {
    return { sum: data.reduce((a, b) => a + b, 0), topic: ctx.getTopic() };
  }
  @MessagePattern({ cmd: t('obj') })
  obj(data: unknown) {
    return data;
  }
  @MessagePattern(t('count'))
  async *count(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern(t('fail'))
  fail() {
    throw new RpcException({ code: 'NOPE' });
  }
  @MessagePattern(t('crash'))
  crash() {
    throw new Error('secret');
  }
  @MessagePattern(t('slow'))
  async slow(ms: number) {
    await Bun.sleep(ms);
    return ms;
  }
  @MessagePattern(t('meta'))
  meta(_: unknown, ctx: MqttContext) {
    const packet = ctx.getPacket();
    return { qos: packet.qos, metadata: ctx.getMetadata() ?? null };
  }
  @MessagePattern(t('qos1'), { extras: { qos: 1 } })
  qos1(_: unknown, ctx: MqttContext) {
    return ctx.getPacket().qos;
  }
  @MessagePattern(t('record'))
  record(data: string) {
    return new MqttRecordBuilder(data.toUpperCase())
      .setQoS(1)
      .setProperties({ userProperties: { 'x-served-by': 'svc' } })
      .build();
  }
  @EventPattern(t('event'))
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Svc] })
class SvcModule {}

afterEach(closeOpened);

const startMqtt = (options: MqttTransportOptions = {}, root: unknown = SvcModule) =>
  start(root as typeof SvcModule, options);

describe.skipIf(!MQTT_URL)('MQTT transport', () => {
  test('request–response, object patterns, streams, errors and events', async () => {
    await startMqtt();
    const client = mqttClient();
    expect(await client.send(t('sum'), [1, 2, 3])).toEqual({ sum: 6, topic: t('sum') });
    expect(await client.send({ cmd: t('obj') }, { é: '🚀' })).toEqual({ é: '🚀' });
    const seen: number[] = [];
    for await (const n of client.send<number>(t('count'), 3)) seen.push(n);
    expect(seen).toEqual([0, 1, 2]);
    expect(((await errorOf(client.send(t('fail'), null))) as RpcException).getError()).toEqual({
      code: 'NOPE',
    });
    expect(((await errorOf(client.send(t('crash'), null))) as RpcException).getError()).toEqual({
      status: 'error',
      message: 'Internal server error',
    });
    const many = await Promise.all(
      Array.from({ length: 200 }, (_, i) => client.send<{ sum: number }>(t('sum'), [i, 1])),
    );
    expect(many.every((r, i) => r.sum === i + 1)).toBe(true);
    events.length = 0;
    await client.emit(t('event'), { n: 1 });
    await until(() => events.length === 1);
    expect(events).toEqual([{ n: 1 }]);
  });

  test('a request is a JSON packet on the pattern topic, answered on <topic>/reply', async () => {
    await startMqtt();
    const peer = await raw();
    const replies = await collect(peer, `${t('sum')}/reply`);
    await peer.publishAsync(
      t('sum'),
      JSON.stringify({ pattern: t('sum'), data: [2, 2], id: 'wire-1' }),
    );
    await until(() => replies.length === 1);
    expect(replies[0]!.value).toStrictEqual({
      response: { sum: 4, topic: t('sum') },
      isDisposed: true,
      id: 'wire-1',
    });
    // An object pattern's topic is its JSON, keys sorted.
    const objReplies = await collect(peer, `{"cmd":"${t('obj')}"}/reply`);
    await peer.publishAsync(
      `{"cmd":"${t('obj')}"}`,
      JSON.stringify({ pattern: { cmd: t('obj') }, data: 1, id: 2 }),
    );
    await until(() => objReplies.length === 1);
    expect(objReplies[0]!.value).toStrictEqual({ response: 1, isDisposed: true, id: 2 });
    // A message another system published (no pattern, no data) is an event with it as data,
    // and one that isn't JSON is an event with its text.
    events.length = 0;
    await peer.publishAsync(t('event'), JSON.stringify({ from: 'elsewhere' }));
    await peer.publishAsync(t('event'), 'plain text');
    await until(() => events.length === 2);
    expect(events).toEqual([{ from: 'elsewhere' }, 'plain text']);
  });

  test('a topic holding a wildcard or too long is refused before anything is published', async () => {
    await startMqtt();
    const client = mqttClient();
    expect(String(await errorOf(client.send(t('dev/+/state'), null)))).toContain(
      'is not a topic name',
    );
    expect(String(await errorOf(client.emit(t('a/#'), null)))).toContain('is not a topic name');
    expect(String(await errorOf(client.send(`${t('nul')}\u0000x`, null)))).toContain(
      'is not a topic name',
    );
    expect(String(await errorOf(client.send('x'.repeat(70_000), null)))).toContain('65535 bytes');
    // The connection is still good.
    expect(await client.send(t('sum'), [1])).toEqual({ sum: 1, topic: t('sum') });
  });

  test('records: QoS and MQTT 5 user properties, both ways', async () => {
    await startMqtt({ protocolVersion: 5 });
    const client = mqttClient({ protocolVersion: 5, userProperties: { tenant: 'acme', v: '1' } });
    // The native wire's marker travels as a user property too.
    expect(await client.send(t('meta'), null)).toEqual({
      qos: 0,
      metadata: { 'bv-wire': '1', tenant: 'acme', v: '1' },
    });
    // A record's QoS goes on the PUBLISH; its user properties win over the client's.
    const record = new MqttRecordBuilder({})
      .setQoS(1)
      .setProperties({ userProperties: { v: '2', multi: ['a', 'b'] } })
      .build();
    // The server subscribes with QoS 0, so the broker delivers at most that.
    expect(await client.send(t('meta'), record)).toEqual({
      qos: 0,
      metadata: { 'bv-wire': '1', tenant: 'acme', v: '2' },
    });
    // A returned record's data is the reply; its options go on the reply message.
    expect(await client.send(t('record'), 'abc')).toBe('ABC');
    const peer = await raw(5);
    const replies = await collect(peer, `${t('record')}/reply`);
    await peer.publishAsync(
      t('record'),
      JSON.stringify({ pattern: t('record'), data: 'x', id: 1 }),
    );
    await until(() => replies.length === 1);
    expect(replies[0]!.value).toEqual({ response: 'X', isDisposed: true, id: 1 });
    expect(replies[0]!.packet.qos).toBe(1);
    expect(replies[0]!.packet.properties?.userProperties).toEqual({ 'x-served-by': 'svc' });
    const built = new MqttRecordBuilder(1).setRetain(true).setDup(false).setData(2).build();
    expect(built).toBeInstanceOf(MqttRecord);
    expect([built.data, built.options]).toEqual([2, { retain: true, dup: false }]);
  });

  test('subscribeOptions set the QoS the server subscribes with', async () => {
    await startMqtt({ protocolVersion: 5, subscribeOptions: { qos: 1 } });
    const client = mqttClient({ protocolVersion: 5 });
    const record = new MqttRecordBuilder(null).setQoS(1).build();
    expect(await client.send(t('meta'), record)).toEqual({ qos: 1, metadata: { 'bv-wire': '1' } });
  });

  test('a handler subscribes with its own QoS through extras', async () => {
    await startMqtt();
    const client = mqttClient();
    const record = new MqttRecordBuilder(null).setQoS(1).build();
    // Subscribed with QoS 1 (the server's default is 0), so a QoS 1 message arrives as one.
    expect(await client.send(t('qos1'), record)).toBe(1);
    // Native: MQTT 5 by default, with the marker as a user property.
    expect(await client.send(t('meta'), record)).toEqual({ qos: 0, metadata: { 'bv-wire': '1' } });
  });

  test('close() lets a request in flight reply; the client fails what is left', async () => {
    const { app } = await startMqtt();
    const client = mqttClient();
    const slow = client.send(t('slow'), 150).toPromise();
    await Bun.sleep(50);
    await app.close();
    expect(await slow).toBe(150);
    const pending = errorOf(client.send(t('slow'), 5000).toPromise());
    await Bun.sleep(20);
    await client.close();
    expect(await pending).toBeInstanceOf(RpcConnectionError);
  });

  test('microserviceCheck: up through a client or inline, down when unreachable', async () => {
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'SVC', transport: Transport.MQTT, options: { url: MQTT_URL } },
        ]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);
    track(app);
    await app.init();
    const result = await app.get(HealthCheckService).check([
      microserviceCheck({ client: 'SVC' }),
      microserviceCheck({ transport: Transport.MQTT, options: { url: MQTT_URL } }),
      microserviceCheck({
        name: 'gone',
        transport: Transport.MQTT,
        options: { url: 'mqtt://127.0.0.1:1', reconnectPeriod: 0 },
      }),
    ]);
    expect(result.status).toBe('error');
    expect(Object.keys(result.info ?? {}).sort()).toEqual(['microservice', 'microservice:SVC']);
    expect(Object.keys(result.error ?? {})).toEqual(['gone']);
  });
});
