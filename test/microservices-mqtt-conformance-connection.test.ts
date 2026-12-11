/**
 * bunavel's MQTT client against real brokers, over MQTT 3.1.1 and 5: keep-alive timeouts,
 * reconnects (subscriptions made again, queued messages sent in order), reason codes of
 * refused subscriptions and connections, and packet size limits both ways. Needs
 * TEST_MQTT_CONFORMANCE (see fixtures/mqtt-conformance-helpers.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import {
  BROKERS,
  VERSIONS,
  closeAll,
  connected,
  namespace,
  open,
  payloads,
  proxyTo,
  publish,
  subscribe,
  until,
} from './fixtures/mqtt-conformance-helpers';

afterEach(closeAll);

const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: Error & { code?: unknown }) => e,
  );

for (const { name, url } of BROKERS)
  for (const v of VERSIONS)
    describe(`bunavel MQTT client on ${name}, MQTT ${v === 5 ? '5' : '3.1.1'}: connection`, () => {
      const protocolVersion = v;

      test('a broker gone silent is noticed by keep-alive, and the client reconnects', async () => {
        const p = await proxyTo(url);
        const c = await connected(p.url('mqtt'), { protocolVersion, keepalive: 1 });

        p.hold();
        const started = Date.now();

        await until(() => c.errors.some((e) => e.message === 'Keepalive timeout'), 4000);
        // A PINGREQ after a quiet second, then a second for its PINGRESP.
        expect(Date.now() - started).toBeLessThan(3500);
        expect(c.events).toContain('offline');
        expect(c.client.connected).toBe(false);
        p.release();
        await until(() => c.client.connected, 3000);
      });

      test('after a reconnect: subscriptions made again, queued messages sent in order', async () => {
        const ns = namespace();
        const watcher = await connected(url, { protocolVersion });

        await subscribe(watcher.client, `${ns}/out`, { qos: 1 });
        const p = await proxyTo(url);
        const c = await connected(p.url('mqtt'), { protocolVersion });

        await subscribe(c.client, `${ns}/in`, { qos: 1 });
        p.stop();
        await until(() => !c.client.connected);
        const queued = [
          publish(c.client, `${ns}/out`, 'q1', { qos: 0 }),
          publish(c.client, `${ns}/out`, 'q2', { qos: 1 }),
          publish(c.client, `${ns}/out`, 'q3', { qos: 2 }),
        ];

        await Bun.sleep(150);
        expect(watcher.messages).toEqual([]);
        p.start();
        await Promise.all(queued);
        await until(() => watcher.messages.length === 3);
        expect(payloads(watcher, `${ns}/out`)).toEqual(['q1', 'q2', 'q3']);
        // The SUBSCRIBE went out before the queued messages: this reaches the client.
        await publish(watcher.client, `${ns}/in`, 'back', { qos: 1 });
        await until(() => c.messages.length === 1);
        expect(payloads(c, `${ns}/in`)).toEqual(['back']);
        expect(c.events.filter((e) => e === 'connect').length).toBe(2);
      });

      test('a refused subscription reports its reason code; a malformed filter is refused before it goes', async () => {
        const c = await connected(url, { protocolVersion });

        if (name.startsWith('emqx')) {
          // EMQX's default authorization denies `#` to clients not on localhost.
          const error = await errorOf(subscribe(c.client, '#'));

          expect(error?.code).toBe(v === 5 ? 0x87 : 0x80);
          expect(error?.message).toBe(
            v === 5 ? 'Subscribe error: Not authorized' : 'Subscribe error: Unspecified error',
          );
          // The connection stays up.
          await publish(c.client, `${namespace()}/still`, 'up', { qos: 1 });
        }

        // Checked as mqtt.js checks it: the broker would drop the connection over it.
        const error = await errorOf(subscribe(c.client, 'a/#/b'));

        expect(error?.message).toBe('Invalid topic a/#/b');
        await publish(c.client, `${namespace()}/still`, 'up', { qos: 1 });
        expect(c.events).not.toContain('close');
      });

      test('a refused connection reports its reason code and is not retried by default', async () => {
        const c = open(url, { protocolVersion, clientId: '', clean: false });

        await until(() => c.events.includes('close') || c.events.includes('connect'));

        if (v === 4 || name.startsWith('emqx')) {
          expect(c.errors[0]?.code).toBe(v === 5 ? 0x85 : 2);
          expect(c.errors[0]?.message).toMatch(
            /^Connection refused: (Identifier rejected|Client Identifier not valid)$/,
          );
          await Bun.sleep(200);
          expect(c.events).not.toContain('reconnect');
        } else {
          // mosquitto assigns an id over MQTT 5 rather than refuse.
          expect(c.client.connackPacket?.properties?.assignedClientIdentifier).toEqual(
            expect.any(String),
          );
        }
      });

      test('a message over the broker’s maximum packet size fails without costing the connection', async () => {
        const c = await connected(url, { protocolVersion });
        const limit = c.client.connackPacket?.properties?.maximumPacketSize as number | undefined;

        if (v === 5) expect(limit).toEqual(expect.any(Number));

        if (limit === undefined) return;

        const error = await errorOf(
          publish(c.client, `${namespace()}/big`, Buffer.alloc(limit), { qos: 1 }),
        );

        expect(error?.message).toContain("over the broker's maximum packet size");
        await publish(c.client, `${namespace()}/small`, 'fits', { qos: 1 });
        expect(c.client.connected).toBe(true);
      });

      test('a message over the client’s maximum packet size is never read whole', async () => {
        const ns = namespace();
        const c = await connected(url, { protocolVersion, maxPacketSize: 1024 });

        await subscribe(c.client, `${ns}/+`, { qos: 1 });
        const pub = await connected(url, { protocolVersion });

        await publish(pub.client, `${ns}/big`, Buffer.alloc(4000, 1), { qos: 1 });
        await publish(pub.client, `${ns}/small`, 'fits', { qos: 1 });

        if (v === 5) {
          // Told the limit in CONNECT, the broker drops the big one for this client.
          await until(() => c.messages.length === 1);
          expect(c.messages[0]!.topic).toBe(`${ns}/small`);
          expect(c.events).not.toContain('close');
        } else {
          // Refused from its header: a protocol error, and a new connection.
          await until(() => c.events.includes('close'));
          expect(c.messages.map((m) => m.topic)).not.toContain(`${ns}/big`);
          await until(() => c.client.connected);
        }
      });
    });

describe('bunavel MQTT client: what it refuses', () => {
  test('MQTT over WebSockets and MQTT 5 enhanced authentication', () => {
    expect(() => new BunavelMqttClient('ws://127.0.0.1:1/mqtt')).toThrow(
      /doesn't speak MQTT over WebSockets/,
    );
    expect(() => new BunavelMqttClient('wss://127.0.0.1:1/mqtt')).toThrow(/use client: 'mqtt.js'/);
    expect(
      () =>
        new BunavelMqttClient('mqtt://127.0.0.1:1', {
          protocolVersion: 5,
          properties: { authenticationMethod: 'SCRAM-SHA-1' },
        }),
    ).toThrow(/doesn't support MQTT 5 enhanced authentication/);
  });

  test('an unknown scheme, and a bad port', () => {
    expect(() => new BunavelMqttClient('http://127.0.0.1:1')).toThrow(
      /starts with one of mqtt:\/\//,
    );
    expect(() => new BunavelMqttClient('mqtt://127.0.0.1:99999')).toThrow();
  });
});
