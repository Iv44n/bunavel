/**
 * MQTT on the native wire (TEST_MQTT_URL): each client's replies on a topic of its own, over
 * MQTT 5 (the default) and 3.1.1; clients of the 'nest' wire still answered on
 * `<topic>/reply`; a codec mismatch told at once (by MQTT 5 properties, or JSON's envelope);
 * reply topics a server won't use.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import mqtt from 'mqtt';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  EventPattern,
  type ClientOptions,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import { MqttClientTransport } from 'bunavel/microservices/mqtt';
import {
  closeOpened,
  events,
  MQTT_URL,
  opened,
  P,
  start,
  tagged,
  tilde,
} from './fixtures/codec-fixtures';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';

afterEach(closeOpened);

/** A plain `mqtt` client recording what arrives on `filter`. */
async function spy(filter: string) {
  const raw = await mqtt.connectAsync(MQTT_URL!, { protocolVersion: 5 });

  opened.push({ close: () => raw.endAsync() });
  const seen: Array<{ topic: string; text: string }> = [];

  raw.on('message', (topic, payload) => seen.push({ topic, text: payload.toString() }));
  await raw.subscribeAsync(filter);

  return { raw, seen };
}

function client(options: Partial<ClientOptions>, mqttOptions: object = {}) {
  const proxy = createClient({
    transport: 'MQTT',
    options: { url: MQTT_URL, ...mqttOptions },
    timeout: 3000,
    ...options,
  } as ClientOptions);

  opened.push(proxy);

  return proxy;
}

const server = (wire: Partial<MicroserviceOptions>, mqttOptions: object = {}) =>
  start('MQTT', { ...wire, options: { url: MQTT_URL, ...mqttOptions } } as MicroserviceOptions);

describe.skipIf(!MQTT_URL)('MQTT on the native wire', () => {
  for (const protocolVersion of [5, 4] as const)
    test(`replies reach their own client only (MQTT ${protocolVersion === 5 ? '5' : '3.1.1'})`, async () => {
      await server({ wire: 'native', codec: tagged }, { protocolVersion });
      const shared = await spy(`${P('echo')}/reply`);
      const own = await spy('b/r/#');
      const a = client({ wire: 'native', codec: tagged }, { protocolVersion });
      const b = client({ wire: 'native', codec: tagged }, { protocolVersion });

      expect(await a.send(P('echo'), 'a')).toEqual({ echoed: 'a' });
      expect(await b.send(P('echo'), 'b')).toEqual({ echoed: 'b' });
      const items: number[] = [];

      for await (const n of a.send<number>(P('count'), 3)) items.push(n);

      expect(items).toEqual([0, 1, 2]);
      await until(() => own.seen.length === 2 + 4, 3000);
      // Two topics, one per client, and nothing on the pattern's shared reply topic.
      expect(new Set(own.seen.map((m) => m.topic)).size).toBe(2);
      expect(shared.seen).toEqual([]);
    });

  // The protocol-version preload (test/fixtures/mqtt-protocol-version.ts) changes the defaults.
  test.skipIf(Boolean(process.env.MQTT_PROTOCOL_VERSION))(
    "MQTT 5 by default on the native wire, whatever the codec; 3.1.1 on the 'nest' wire",
    async () => {
      const versionOf = async (options: object, wire: object) => {
        const c = new MqttClientTransport({ url: MQTT_URL, ...options }, wire);

        opened.push(c);
        await c.connect();

        return { version: c.unwrap().options.protocolVersion, raw: c.unwrap() };
      };

      const json = await versionOf({}, { wire: 'native' });

      expect(json.version).toBe(5);
      expect((await versionOf({}, { wire: 'native', codec: tagged })).version).toBe(5);
      expect((await versionOf({}, { wire: 'nest' })).version).toBe(4);
      // An explicit version wins.
      expect((await versionOf({ protocolVersion: 4 }, { wire: 'native' })).version).toBe(4);

      // On bunavel's client unless told (MQTT_CLIENT or client).
      if (!process.env.MQTT_CLIENT) expect(json.raw).toBeInstanceOf(BunavelMqttClient);

      const mqttJs = await versionOf({ client: 'mqtt.js' }, { wire: 'native' });

      expect(mqttJs.raw).not.toBeInstanceOf(BunavelMqttClient);
      expect(mqttJs.version).toBe(5);
    },
  );

  test("a server of the 'nest' wire answers elsewhere: the timeout says so", async () => {
    await server({ wire: 'nest' });
    const native = client({ wire: 'native', timeout: 500 });

    await expect(Promise.resolve(native.send(P('echo'), 1))).rejects.toThrow(
      `No reply to "${P('echo')}" within 500ms; "${P('echo')}" answered nothing on the native wire; a @nestjs/microservices server needs wire: 'nest'`,
    );
  });

  test('the client keeps its own reply topic for as long as it is open', async () => {
    await server({ wire: 'native' });
    const transport = new MqttClientTransport(
      { url: MQTT_URL, replyTopicIdleTimeout: 20 },
      { wire: 'native' },
    );
    const proxy = createClient({ customClass: () => transport });

    opened.push(proxy);
    expect(await proxy.send(P('echo'), 1)).toEqual({ echoed: 1 });
    await Bun.sleep(100);
    const topics = (transport as unknown as { conn: { replies: { topics: Map<string, unknown> } } })
      .conn.replies.topics;

    expect([...topics.keys()]).toEqual([expect.stringMatching(/^b\/r\/[A-Za-z0-9_-]{8}$/)]);
  });

  test("a client of the 'nest' wire is answered on <topic>/reply, in JSON", async () => {
    await server({ wire: 'native', codec: tagged });
    const nest = client({ wire: 'nest' });

    expect(await nest.send(P('echo'), { a: 1 })).toEqual({ echoed: { a: 1 } });
    events.length = 0;
    await nest.emit(P('seen'), 'from nest');
    await until(() => events.length === 1, 3000);
    expect(events).toEqual(['from nest']);
  });

  test('over MQTT 5 another codec is an error at once', async () => {
    await server({ wire: 'native', codec: tagged }, { protocolVersion: 5 });
    const other = client({ wire: 'native', codec: tilde }, { protocolVersion: 5 });
    const began = Date.now();

    await expect(Promise.resolve(other.send(P('echo'), 1))).rejects.toThrow(
      'MQTT: a message encoded as "application/x-tilde"; this side\'s codec "tagged" reads "application/x-tagged"',
    );
    expect(Date.now() - began).toBeLessThan(1500);
  });

  test('a native JSON request to a server with another codec is an error at once', async () => {
    // JSON goes without MQTT 5 properties: the server refuses it by its envelope marker.
    await server({ wire: 'native', codec: tagged });
    const json = client({ wire: 'native' });
    const began = Date.now();

    await expect(Promise.resolve(json.send(P('echo'), 1))).rejects.toThrow(
      'MQTT: a message encoded as "application/json"; this side\'s codec "tagged" reads "application/x-tagged"',
    );
    expect(Date.now() - began).toBeLessThan(1500);
  });

  test("another codec's bytes, unreadable to a JSON server on MQTT 3.1.1, are dropped with a warning", async () => {
    // MQTT 3.1.1 carries no properties: the content type of the other codec doesn't arrive.
    const app = await server({ wire: 'native' }, { protocolVersion: 4 });
    const other = client({ wire: 'native', codec: tagged }, { protocolVersion: 4 });

    events.length = 0;
    await other.emit(P('seen'), 'garbled');
    await until(() => app.logs.warnings.some((w) => w.includes('dropped a message')), 3000);
    await Bun.sleep(100);
    expect(events).toEqual([]);
    expect(app.logs.warnings.find((w) => w.includes('dropped a message'))).toContain(
      'not application/json',
    );
  });

  test('an unreadable request over MQTT 5 is answered with the reason on its Response Topic', async () => {
    await server({ wire: 'native' }, { protocolVersion: 5 });
    const replyTo = `b/r/${crypto.randomUUID().slice(0, 8)}`;
    const replies = await spy(replyTo);
    const raw = await mqtt.connectAsync(MQTT_URL!, { protocolVersion: 5 });

    opened.push({ close: () => raw.endAsync() });
    await raw.publishAsync(P('echo'), Buffer.from([0xb1, 0x00, 0xff]), {
      properties: { responseTopic: replyTo, correlationData: Buffer.from('r1') },
    });
    await until(() => replies.seen.length === 1, 3000);
    const reply = JSON.parse(replies.seen[0]!.text);

    expect(reply.id).toBe('r1');
    expect(reply.err).toContain('MQTT: a message that is not application/json');
  });

  test("a 'nest' server's # filter still gets other systems' messages under <replyPrefix>/r/", async () => {
    const prefix = `nr${crypto.randomUUID().slice(0, 8)}`;
    const seen: unknown[] = [];

    @Controller()
    class Everything {
      @EventPattern(`${prefix}/#`)
      on(data: unknown) {
        seen.push(data);
      }
    }
    @Module({ controllers: [Everything] })
    class EverythingModule {}
    const app = await Bunavel.createMicroservice(EverythingModule, {
      transport: 'MQTT',
      wire: 'nest',
      options: { url: MQTT_URL, replyPrefix: prefix },
    } as MicroserviceOptions);

    app.logger = captureLogs().logger;
    opened.push(app);
    await app.listen();
    const raw = await mqtt.connectAsync(MQTT_URL!);

    opened.push({ close: () => raw.endAsync() });
    // A native peer's reply there (unmarked, reply-shaped) is still skipped...
    const reply = { id: '1', response: 2, isDisposed: true };

    await raw.publishAsync(`${prefix}/r/abc`, JSON.stringify(reply));
    // ...and so is a native server's refusal, sent unmarked in the 'nest' format.
    const refusal = { id: '2', err: 'MQTT: refused', status: 'error', isDisposed: true };

    await raw.publishAsync(`${prefix}/r/abc`, JSON.stringify(refusal));
    // ...a sensor of another system publishing a plain JSON object isn't.
    await raw.publishAsync(`${prefix}/r/sensor`, JSON.stringify({ temp: 20 }));
    await until(() => seen.length === 1, 3000);
    await Bun.sleep(100);
    expect(seen).toEqual([{ temp: 20 }]);
  });

  test("a request whose reply topic isn't a client's is dropped", async () => {
    const app = await server({ wire: 'native' });
    const evil = await spy('evil/#');
    const raw = await mqtt.connectAsync(MQTT_URL!);

    opened.push({ close: () => raw.endAsync() });
    const request = { pattern: P('echo'), data: 1, id: '1' };

    // In the envelope's marker, and as a `replyTo` key, which names no reply topic.
    await raw.publishAsync(P('echo'), JSON.stringify({ ...request, bv: 'evil/topic' }));
    await raw.publishAsync(P('echo'), JSON.stringify({ ...request, bv: 1, replyTo: 'evil/x' }));
    // Not under the prefix, though it starts with it.
    await raw.publishAsync(P('echo'), JSON.stringify({ ...request, bv: 'b/rx/evil' }));
    await until(
      () => app.logs.warnings.filter((w) => w.includes('reply topic')).length === 3,
      3000,
    );
    await Bun.sleep(100);
    expect(evil.seen).toEqual([]);
  });
});
