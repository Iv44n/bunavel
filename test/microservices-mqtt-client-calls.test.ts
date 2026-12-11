/**
 * bunavel's MQTT client's calls at their edges: an unsubscribe before the SUBACK, end() with
 * properties it can't encode, callbacks in the options' place, keep-alive while the socket is
 * full, a CONNACK with Receive Maximum 0, property values out of range, and the label of TLS
 * turned on by options. No real broker needed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import { MqttConnection } from '../packages/microservices/src/transports/mqtt/client/mqtt-connection';
import { propertiesError } from '../packages/microservices/src/transports/mqtt/client/mqtt-ops';
import { mqttTarget } from '../packages/microservices/src/transports/mqtt/client/mqtt-target';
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

function client(url: string, options: Record<string, unknown> = {}) {
  const c = new BunavelMqttClient(url, { reconnectPeriod: 0, ...options });
  const errors: Error[] = [];

  c.on('error', (e) => errors.push(e));
  cleanup.push(() => c.endAsync(true));

  return { c, errors };
}

function broker(version: 4 | 5) {
  const b = scriptedBroker(version);

  cleanup.push(() => b.stop());

  return b;
}

describe('bunavel MQTT client calls', () => {
  test('a topic unsubscribed before its SUBACK is not made again on reconnect', async () => {
    const b = broker(4);
    let suback: (() => void) | undefined;

    b.onPacket = (conn, p) => {
      if (p.cmd === 'subscribe' && conn.n === 1)
        suback = () => conn.send({ cmd: 'suback', messageId: p.messageId, granted: [0] });

      if (p.cmd === 'unsubscribe') conn.send({ cmd: 'unsuback', messageId: p.messageId });
    };

    const { c } = client(b.url, { protocolVersion: 4, reconnectPeriod: 20 });

    await until(() => c.connected);
    let granted = false;

    c.subscribe('gone', () => (granted = true));
    await until(() => suback !== undefined);
    c.unsubscribe('gone');
    await until(() => sent(b, 'unsubscribe').length === 1);
    suback!();
    await until(() => granted);
    b.current!.drop();
    await until(() => b.connections === 2 && c.connected);
    await Bun.sleep(100);
    expect(sent(b, 'subscribe').map((r) => r.n)).toEqual([1]);
  });

  test('end() with properties it cannot encode fails, and leaves the client usable', async () => {
    const b = broker(5);
    const { c } = client(b.url, { protocolVersion: 5 });

    await until(() => c.connected);
    const error = await new Promise<unknown>((resolve) =>
      c.end(false, { properties: { bogus: 1 } as never }, resolve as () => void),
    );

    expect((error as Error).message).toBe('MQTT: unknown MQTT 5 property "bogus"');
    expect(c.disconnecting).toBe(false);
    await c.endAsync();
    await until(() => sent(b, 'disconnect').length === 1);
  });

  test('publish(topic, message, cb) and subscribe(topic, cb) call back', async () => {
    const b = broker(4);

    b.onPacket = (conn, p) => {
      if (p.cmd === 'subscribe') conn.send({ cmd: 'suback', messageId: p.messageId, granted: [0] });
    };

    const { c } = client(b.url, { protocolVersion: 4 });

    await until(() => c.connected);
    await new Promise<void>((resolve, reject) =>
      c.publish('t', 'x', (e) => (e ? reject(e) : resolve())),
    );
    await new Promise<void>((resolve, reject) =>
      c.subscribe('t', (e) => (e ? reject(e) : resolve())),
    );
  });

  test('keep-alive while the socket takes nothing queues a PINGREQ an interval, at most', async () => {
    const conn = new MqttConnection(mqttTarget('mqtt://127.0.0.1:1'), 1 << 20, false, {
      onPackets: () => {},
      onClose: () => {},
    });
    // A socket that refuses every write, as one under backpressure does.
    const socket = { write: () => -1, setNoDelay: () => {}, terminate: () => {}, end: () => {} };

    Object.assign(conn, { socket, lastWrite: 0 });
    let timedOut = false;

    conn.startKeepalive(1, 10_000, () => (timedOut = true));
    cleanup.push(() => conn.terminate());
    await Bun.sleep(2300);
    // Each PINGREQ is 2 bytes, held in `out`: one at 1 s, one at 2 s.
    expect(conn.out.pos / 2).toBeLessThanOrEqual(2);
    expect(timedOut).toBe(false);
  });

  test('a CONNACK with Receive Maximum 0 is a protocol error', async () => {
    const b = broker(5);

    b.connack = () => ({
      cmd: 'connack',
      reasonCode: 0,
      sessionPresent: false,
      properties: { receiveMaximum: 0 },
    });
    const { c, errors } = client(b.url, { protocolVersion: 5 });

    await until(() => errors.length > 0);
    expect(errors[0]!.message).toBe('Protocol error: a CONNACK with Receive Maximum 0');
    expect(c.connected).toBe(false);
  });

  test('property values out of range are refused, not truncated', () => {
    expect(propertiesError({ receiveMaximum: 70_000 })?.message).toContain('expected 0 to 65535');
    expect(propertiesError({ payloadFormatIndicator: true })).toBeUndefined();
    expect(propertiesError({ topicAlias: -1 })?.message).toContain('expected 0 to 65535');
    expect(propertiesError({ messageExpiryInterval: 2 ** 32 })?.message).toContain('4294967295');
  });

  test('TLS turned on by options shows as mqtts:// in messages', () => {
    expect(mqttTarget('mqtt://broker', { tls: true }).label).toBe('mqtts://broker:1883');
    expect(mqttTarget('ssl://broker').label).toBe('ssl://broker:8883');
  });
});
