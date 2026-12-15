/**
 * bunavel's MQTT client against a scripted broker: QoS 2 received twice is handed over once,
 * QoS 1 and 2 in flight are sent again after a reconnect (a PUBLISH with DUP, or the
 * PUBREL), the broker's receive maximum, packet-id allocation, a broker's DISCONNECT, and
 * CONNACK timeouts. No real broker needed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import { scriptedBroker, sent, type ScriptedBroker } from './fixtures/mqtt-scripted-broker';

const cleanup: Array<() => unknown> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function setup(version: 4 | 5, options: Record<string, unknown> = {}) {
  const broker = scriptedBroker(version);
  const client = new BunavelMqttClient(broker.url, {
    protocolVersion: version,
    reconnectPeriod: 20,
    ...options,
  });
  const messages: Array<{ topic: string; payload: string; dup: boolean; qos: number }> = [];
  const errors: Array<Error & { code?: unknown }> = [];

  client.on('message', (topic, payload, p) =>
    messages.push({ topic, payload: payload.toString(), dup: p.dup, qos: p.qos }),
  );
  client.on('error', (e) => errors.push(e));
  cleanup.push(
    () => broker.stop(),
    () => client.endAsync(true),
  );

  return { broker, client, messages, errors };
}

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(5);
  }
}

const connectedTo = (b: ScriptedBroker, c: BunavelMqttClient) =>
  until(() => c.connected && b.current !== undefined);

const publish = (c: BunavelMqttClient, topic: string, payload: string, qos: number) =>
  new Promise<void>((resolve, reject) =>
    c.publish(topic, payload, { qos }, (e) => (e ? reject(e) : resolve())),
  );

for (const version of [4, 5] as const)
  describe(`bunavel MQTT client, MQTT ${version === 5 ? '5' : '3.1.1'}`, () => {
    test('a QoS 2 message received again before its PUBREL is handed over once', async () => {
      const { broker, client, messages } = setup(version);

      await connectedTo(broker, client);
      const conn = broker.current!;
      const pub = {
        cmd: 'publish',
        topic: 't',
        payload: Buffer.from('once'),
        qos: 2,
        messageId: 5,
        retain: false,
      };

      conn.send({ ...pub, dup: false });
      conn.send({ ...pub, dup: true });
      await until(() => sent(broker, 'pubrec').length === 2);
      expect(messages.map((m) => m.payload)).toEqual(['once']);
      conn.send({ cmd: 'pubrel', messageId: 5 });
      await until(() => sent(broker, 'pubcomp').length === 1);
      // Released: the id can carry a new message.
      conn.send({ ...pub, payload: Buffer.from('next'), dup: false });
      await until(() => messages.length === 2);
      // A QoS 1 copy sent again is handed over again (at least once).
      conn.send({
        cmd: 'publish',
        topic: 't',
        payload: Buffer.from('q1'),
        qos: 1,
        messageId: 6,
        dup: false,
        retain: false,
      });
      conn.send({
        cmd: 'publish',
        topic: 't',
        payload: Buffer.from('q1'),
        qos: 1,
        messageId: 6,
        dup: true,
        retain: false,
      });
      await until(() => sent(broker, 'puback').length === 2);
      expect(messages.map((m) => [m.payload, m.dup])).toEqual([
        ['once', false],
        ['next', false],
        ['q1', false],
        ['q1', true],
      ]);
    });

    test('QoS 1 and 2 in flight go again after a reconnect: PUBLISH with DUP, then the PUBREL', async () => {
      const { broker, client } = setup(version, { clean: false, clientId: 'resend' });

      broker.connack = (n) => ({
        cmd: 'connack',
        returnCode: 0,
        reasonCode: 0,
        sessionPresent: n > 1,
      });
      await connectedTo(broker, client);
      const done: string[] = [];

      void publish(client, 'a', '1', 1).then(() => done.push('q1'));
      void publish(client, 'b', '2', 2).then(() => done.push('q2'));
      await until(() => sent(broker, 'publish').length === 2);
      const first = sent(broker, 'publish').map((r) => r.packet);

      expect(first.map((p) => [p.messageId, p.dup])).toEqual([
        [1, false],
        [2, false],
      ]);
      broker.current!.drop();
      await until(() => broker.connections === 2 && sent(broker, 'publish').length === 4);
      const again = sent(broker, 'publish')
        .slice(2)
        .map((r) => r.packet);

      expect(again.map((p) => [p.topic, p.messageId, p.dup, p.qos])).toEqual([
        ['a', 1, true, 1],
        ['b', 2, true, 2],
      ]);
      broker.current!.send({ cmd: 'puback', messageId: 1 });
      broker.current!.send({ cmd: 'pubrec', messageId: 2 });
      await until(() => sent(broker, 'pubrel').length === 1);
      expect(done).toEqual(['q1']);
      // Lost before its PUBCOMP: the PUBREL goes again, not the PUBLISH.
      broker.current!.drop();
      await until(() => broker.connections === 3 && sent(broker, 'pubrel').length === 2);
      expect(sent(broker, 'publish').length).toBe(4);
      broker.current!.send({ cmd: 'pubcomp', messageId: 2 });
      await until(() => done.length === 2);
    });

    test('packet ids skip those in flight, and wrap after 65535', async () => {
      const { broker, client } = setup(version);

      broker.onPacket = (conn, p) => {
        // Id 1 stays in flight; the rest are acknowledged at once.
        if (p.cmd === 'publish' && p.messageId !== 1)
          conn.send({ cmd: 'puback', messageId: p.messageId });
      };

      await connectedTo(broker, client);
      const all = [publish(client, 't', '', 1)];

      await until(() => sent(broker, 'publish').length === 1);
      // Jump near the wrap rather than send 65,535 messages.
      (client as unknown as { session: { lastId: number } }).session.lastId = 65_532;

      for (let i = 0; i < 6; i++) all.push(publish(client, 't', '', 1));

      // Handled now: if the test fails early, closing the client rejects them all.
      const settled = Promise.all(all);

      settled.catch(() => {});
      await until(() => sent(broker, 'publish').length === 7);
      const ids = sent(broker, 'publish').map((r) => r.packet.messageId as number);

      // Id 1 is still in flight, so the wrap goes on to 2.
      expect(ids).toEqual([1, 65_533, 65_534, 65_535, 2, 3, 4]);
      broker.current!.send({ cmd: 'puback', messageId: 1 });
      await settled;
    });

    test('the client stops on CONNACK timeout, and reconnects', async () => {
      const { broker, client, errors } = setup(version, { connectTimeout: 150 });

      broker.connack = (n) =>
        n === 1 ? null : { cmd: 'connack', returnCode: 0, reasonCode: 0, sessionPresent: false };
      await until(() => client.connected);
      expect(errors.map((e) => e.message)).toEqual(['connack timeout']);
    });

    test('keep-alive: a PINGREQ once nothing was sent for the interval', async () => {
      const { broker, client } = setup(version, { keepalive: 1 });

      await connectedTo(broker, client);
      const started = Date.now();

      await until(() => sent(broker, 'pingreq').length === 1, 2500);
      expect(Date.now() - started).toBeGreaterThan(800);
    });
  });

describe('bunavel MQTT client, MQTT 5 only', () => {
  test("the broker's receive maximum bounds what is in flight; what comes after waits in order", async () => {
    const { broker, client } = setup(5);

    broker.connack = () => ({
      cmd: 'connack',
      reasonCode: 0,
      sessionPresent: false,
      properties: { receiveMaximum: 2 },
    });
    await connectedTo(broker, client);

    for (let i = 0; i < 5; i++) void publish(client, 't', String(i), 1);

    void publish(client, 't', 'qos0', 0);
    await Bun.sleep(50);
    expect(sent(broker, 'publish').map((r) => String(r.packet.payload))).toEqual(['0', '1']);
    broker.current!.send({ cmd: 'puback', messageId: 1 });
    await until(() => sent(broker, 'publish').length === 3);

    for (const id of [2, 3, 4, 5]) broker.current!.send({ cmd: 'puback', messageId: id });

    await until(() => sent(broker, 'publish').length === 6);
    expect(sent(broker, 'publish').map((r) => String(r.packet.payload))).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      'qos0',
    ]);
  });

  test("a broker's DISCONNECT is reported with its reason code, and the client reconnects", async () => {
    const { broker, client, errors } = setup(5);

    await connectedTo(broker, client);
    broker.current!.send({ cmd: 'disconnect', reasonCode: 0x89 });
    await until(() => broker.connections === 2 && client.connected);
    expect(errors.map((e) => [e.message, e.code])).toEqual([
      ['Disconnected by the broker: Server busy', 0x89],
    ]);
  });

  test('a PUBACK reason code of 0x80 or more fails the publish', async () => {
    const { broker, client } = setup(5);

    broker.onPacket = (conn, p) => {
      if (p.cmd === 'publish')
        conn.send({ cmd: 'puback', messageId: p.messageId, reasonCode: 0x97 });
    };

    await connectedTo(broker, client);
    const error = await publish(client, 't', 'x', 1).catch((e: Error & { code?: number }) => e);

    expect(error).toMatchObject({ message: 'Publish error: Quota exceeded', code: 0x97 });
  });
});
