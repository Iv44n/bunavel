/**
 * bunavel's MQTT client at its edges, against a scripted broker: where it connects without a
 * URL, TLS without verification, how a refused or broken connection is reported, a failure
 * in its constructor, properties it can't encode, a graceful end after a SUBSCRIBE, and
 * keep-alive with a long ping timeout. No real broker needed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import { mqttTarget } from '../packages/microservices/src/transports/mqtt/client/mqtt-target';
import { scriptedBroker, sent } from './fixtures/mqtt-scripted-broker';
import { haveCerts, pem } from './fixtures/mqtt-tls-cert';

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

/** A client whose events are recorded in order, from the start. */
function client(url: string, options: Record<string, unknown> = {}) {
  const c = new BunavelMqttClient(url, { reconnectPeriod: 0, ...options });
  const events: string[] = [];
  const errors: Array<Error & { code?: unknown }> = [];

  c.on('error', (e) => (errors.push(e), events.push('error')));
  c.on('close', () => events.push('close'));
  c.on('connect', () => events.push('connect'));
  cleanup.push(() => c.endAsync(true));

  return { c, events, errors };
}

const broker = (version: 4 | 5, tls?: Parameters<typeof scriptedBroker>[1]) => {
  const b = scriptedBroker(version, tls);

  cleanup.push(() => b.stop());

  return b;
};

describe('bunavel MQTT client edges', () => {
  test('without a URL, the protocol option picks the scheme (TLS keys kept); ws is refused', () => {
    const target = mqttTarget('', { host: 'broker', port: 8883, protocol: 'mqtts', ca: 'CA' });

    expect(target).toMatchObject({
      hostname: 'broker',
      port: 8883,
      tls: { ca: 'CA', serverName: 'broker' },
      label: 'mqtts://broker:8883',
    });
    // As in `mqtt`, the option wins over the URL's scheme; the port follows the scheme.
    expect(mqttTarget('mqtt://broker', { protocol: 'tls' })).toMatchObject({ port: 8883 });
    expect(mqttTarget('').label).toBe('mqtt://localhost:1883');
    expect(() => mqttTarget('', { protocol: 'wss' })).toThrow(/WebSockets/);
    expect(() => mqttTarget('mqtt://broker', { protocol: 'ws' })).toThrow(/WebSockets/);
  });

  test.skipIf(!haveCerts)('host, port and protocol: mqtts connect over TLS', async () => {
    const b = broker(5, { key: pem('key.pem'), cert: pem('cert.pem') });
    const port = Number(new URL(b.url).port);
    const { c } = client('', {
      host: '127.0.0.1',
      port,
      protocol: 'mqtts',
      ca: pem('cert.pem'),
      protocolVersion: 5,
    });

    await until(() => c.connected);
  });

  test.skipIf(!haveCerts)(
    'rejectUnauthorized: false accepts a self-signed certificate',
    async () => {
      const b = broker(5, { key: pem('key.pem'), cert: pem('cert.pem') });
      const lax = client(b.url, { rejectUnauthorized: false, protocolVersion: 5 });

      await until(() => lax.c.connected);
      const strict = client(b.url, { protocolVersion: 5 });

      await until(() => strict.errors.length > 0);
      expect(strict.errors[0]!.message).toMatch(/^TLS: /);
    },
  );

  test('a refused CONNACK is reported before the close', async () => {
    const b = broker(4);

    b.connack = () => ({ cmd: 'connack', returnCode: 5 });
    const { events, errors } = client(b.url, { protocolVersion: 4 });

    await until(() => events.includes('close'));
    expect(events.slice(0, 2)).toEqual(['error', 'close']);
    expect(errors[0]!.message).toStartWith('Connection refused');
  });

  test("a 3.1.1 broker's CONNACK to MQTT 5 is a refusal that says so", async () => {
    const b = broker(4);

    b.connack = () => ({ cmd: 'connack', returnCode: 1 });
    const { events, errors } = client(b.url, { protocolVersion: 5 });

    await until(() => events.includes('close'));
    expect(errors[0]!.message).toBe(
      "Connection refused: the broker doesn't speak MQTT 5; set protocolVersion: 4",
    );
  });

  test('a protocol error closes the connection with an error event', async () => {
    const b = broker(4);

    // A SUBACK with no reason codes is malformed.
    b.onPacket = (conn, p) => {
      if (p.cmd === 'connect') conn.raw(new Uint8Array([0x90, 0x02, 0x00, 0x01]));
    };

    const { events, errors } = client(b.url, { protocolVersion: 4 });

    await until(() => events.includes('close'));
    expect(errors.map((e) => e.code)).toContain('ERR_MQTT_PROTOCOL');
  });

  test('a connect that fails in the constructor reaches the listeners attached after it', async () => {
    const { events } = client('mqtts://127.0.0.1:1', { cert: 'not a PEM', key: 'not a PEM' });

    await until(() => events.includes('close'));
    expect(events[0]).toBe('error');
  });

  test('properties that cannot be encoded fail their own call, not the ones after', async () => {
    const b = broker(5);

    b.onPacket = (conn, p) => {
      if (p.cmd === 'publish') conn.send({ cmd: 'puback', messageId: p.messageId });

      if (p.cmd === 'subscribe') conn.send({ cmd: 'suback', messageId: p.messageId, granted: [0] });
    };

    const { c } = client(b.url, { protocolVersion: 5 });
    const done = (fn: (cb: (e?: Error | null) => void) => void) =>
      new Promise<Error | null | undefined>((resolve) => fn(resolve));
    const bogus = { bogus: 1 } as never;
    // Queued before the CONNACK: refused at once, and the connection still comes up.
    const queued = await done((cb) => c.publish('t', 'x', { qos: 1, properties: bogus }, cb));

    expect(queued?.message).toBe('MQTT: unknown MQTT 5 property "bogus"');
    await until(() => c.connected);
    expect(
      (await done((cb) => c.publish('t', 'x', { qos: 1, properties: bogus }, cb)))?.message,
    ).toContain('bogus');
    expect((await done((cb) => c.subscribe('s', { properties: bogus }, cb)))?.message).toContain(
      'bogus',
    );
    expect(await done((cb) => c.publish('t', 'ok', { qos: 1 }, cb))).toBeFalsy();
    expect(sent(b, 'publish').map((r) => String(r.packet.payload))).toEqual(['ok']);
  });

  test('a graceful end waits for a SUBSCRIBE in flight, then finishes', async () => {
    const b = broker(4);
    let suback: (() => void) | undefined;

    b.onPacket = (conn, p) => {
      if (p.cmd === 'subscribe')
        suback = () => conn.send({ cmd: 'suback', messageId: p.messageId, granted: [0] });
    };

    const { c } = client(b.url, { protocolVersion: 4 });

    await until(() => c.connected);
    c.subscribe('s');
    await until(() => suback !== undefined);
    let ended = false;

    c.end(false, () => (ended = true));
    await Bun.sleep(50);
    expect(ended).toBe(false);
    suback!();
    await until(() => ended);
    // The broker reads it on its own socket, maybe after the client saw the close.
    await until(() => sent(b, 'disconnect').length === 1);
  });

  test('with a ping timeout past the keep-alive interval, pings still go every interval', async () => {
    const b = broker(4);
    const { c } = client(b.url, { protocolVersion: 4, keepalive: 1, pingTimeout: 10_000 });

    await until(() => c.connected);
    await Bun.sleep(2600);
    expect(sent(b, 'pingreq').length).toBeGreaterThanOrEqual(2);
    expect(c.connected).toBe(true);
  });
});
