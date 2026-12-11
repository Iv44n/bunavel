/**
 * bunavel's MQTT client against mqtt.js's options and API: what it reads as mqtt.js does
 * (`auth`, `?clientId=`, `protocolId`, TLS keys), what it refuses rather than ignores, the
 * topic filters and QoS it validates, a SUBACK with the wrong number of codes, end() with a
 * reason code, UNSUBSCRIBE properties and `cbStorePut`. No real broker needed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import { resolveOptions } from '../packages/microservices/src/transports/mqtt/client/mqtt-client-options';
import { scriptedBroker, sent } from './fixtures/mqtt-scripted-broker';

const cleanup: Array<() => unknown> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(5);
  }
}

async function connected(version: 4 | 5) {
  const b = scriptedBroker(version);

  cleanup.push(() => b.stop());
  const c = new BunavelMqttClient(b.url, { protocolVersion: version, reconnectPeriod: 0 });
  const errors: Error[] = [];

  c.on('error', (e) => errors.push(e));
  cleanup.push(() => c.endAsync(true));
  await until(() => c.connected);

  return { b, c, errors };
}

describe('bunavel MQTT client and the options of mqtt.js', () => {
  test('auth, ?clientId=, protocolId and TLS keys are read as mqtt.js reads them', () => {
    const { resolved, target } = resolveOptions('mqtts://broker?clientId=from-url', {
      auth: 'ada:se:cret',
      protocolId: 'MQTT',
      ciphers: 'HIGH',
    });

    expect(resolved).toMatchObject({ username: 'ada', password: 'se:cret', clientId: 'from-url' });
    expect(target.tls).toMatchObject({ ciphers: 'HIGH' });
    expect(() => resolveOptions('mqtt://b', { protocolId: 'MQIsdp' })).toThrow(/protocolId/);
    expect(resolveOptions('mqtt://b', { protocolVersion: 3, protocolId: 'MQIsdp' })).toBeDefined();
  });

  test('a persistent session needs a client id (an empty one goes to the broker)', () => {
    expect(() => resolveOptions('mqtt://b', { clean: false })).toThrow(
      'Missing clientId for unclean clients',
    );
    expect(resolveOptions('mqtt://b', { clean: false, clientId: '' }).resolved.clientId).toBe('');
  });

  test('options it cannot honour are refused, naming mqtt.js', () => {
    for (const option of [
      { servers: [{ host: 'a', port: 1 }] },
      { incomingStore: {} },
      { outgoingStore: {} },
      { messageIdProvider: {} },
      { autoUseTopicAlias: true },
      { autoAssignTopicAlias: true },
      { subscribeBatchSize: 10 },
      { reschedulePings: false },
      { pfx: 'x' },
      { minVersion: 'TLSv1.3' },
      { checkServerIdentity: () => undefined },
      { properties: { authenticationMethod: 'SCRAM' } },
    ])
      expect(() => resolveOptions('mqtt://broker', option)).toThrow(/use client: 'mqtt.js'/);

    process.env.MQTTJS_SOCKS_PROXY = 'socks5://proxy';

    try {
      expect(() => resolveOptions('mqtt://broker', {})).toThrow(/MQTTJS_SOCKS_PROXY/);
    } finally {
      delete process.env.MQTTJS_SOCKS_PROXY;
    }
  });

  test('malformed topic filters and QoS are refused, as mqtt.js validates them', async () => {
    const { b, c } = await connected(4);
    const subscribe = (topic: string, opts: Record<string, unknown> = {}) =>
      new Promise<Error | null>((resolve) => c.subscribe(topic, opts, (e) => resolve(e)));

    for (const topic of ['a/b#', 'a/#/b', 'a+/b', 'a/+b'])
      expect((await subscribe(topic))?.message).toBe(`Invalid topic ${topic}`);

    expect((await subscribe('a', { qos: 3 }))?.message).toBe('Invalid QoS 3');
    expect(sent(b, 'subscribe')).toEqual([]);
  });

  test('a SUBACK with the wrong number of reason codes is a protocol error', async () => {
    const { b, c, errors } = await connected(4);

    b.onPacket = (conn, p) => {
      if (p.cmd === 'subscribe')
        conn.send({ cmd: 'suback', messageId: p.messageId, granted: [0, 0] });
    };

    let failed: Error | null = null;

    c.subscribe('one', {}, (e) => (failed = e));
    await until(() => !c.connected && failed !== null);
    expect(errors[0]!.message).toContain('wrong number of reason codes');
  });

  test('end() takes a DISCONNECT reason code and properties, as in mqtt.js', async () => {
    const { b, c } = await connected(5);
    let ended = false;

    c.end(false, { reasonCode: 4, properties: { reasonString: 'bye' } }, () => (ended = true));
    await until(() => ended && sent(b, 'disconnect').length === 1);
    expect(sent(b, 'disconnect')[0]!.packet).toMatchObject({
      reasonCode: 4,
      properties: { reasonString: 'bye' },
    });
  });

  test('UNSUBSCRIBE carries its MQTT 5 properties; cbStorePut is called', async () => {
    const { b, c } = await connected(5);

    b.onPacket = (conn, p) => {
      if (p.cmd === 'unsubscribe')
        conn.send({ cmd: 'unsuback', messageId: p.messageId, granted: [0] });

      if (p.cmd === 'publish') conn.send({ cmd: 'puback', messageId: p.messageId });
    };

    await new Promise<void>((resolve) =>
      c.unsubscribe('t', { properties: { userProperties: { why: 'done' } } }, () => resolve()),
    );
    expect(sent(b, 'unsubscribe')[0]!.packet).toMatchObject({
      properties: { userProperties: { why: 'done' } },
    });
    let stored = false;

    await new Promise<void>((resolve) =>
      c.publish('t', 'x', { qos: 1, cbStorePut: () => (stored = true) }, () => resolve()),
    );
    expect(stored).toBe(true);
  });
});
