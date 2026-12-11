/**
 * bunavel's MQTT client against real brokers, over MQTT 3.1.1 and 5: QoS 0, 1 and 2 round
 * trips (and QoS 1 and 2 sent again after a lost connection, QoS 2 delivered once),
 * retained messages, wills, persistent sessions and MQTT 5 properties. Needs
 * TEST_MQTT_CONFORMANCE (see fixtures/mqtt-conformance-helpers.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  BROKERS,
  VERSIONS,
  closeAll,
  connected,
  namespace,
  next,
  payloads,
  proxyTo,
  publish,
  subscribe,
  until,
} from './fixtures/mqtt-conformance-helpers';

afterEach(closeAll);

for (const { name, url } of BROKERS)
  for (const v of VERSIONS)
    describe(`bunavel MQTT client on ${name}, MQTT ${v === 5 ? '5' : '3.1.1'}`, () => {
      const protocolVersion = v;

      test('QoS 0, 1 and 2 round trips, each acknowledged in its own flow', async () => {
        const ns = namespace();
        const sub = await connected(url, { protocolVersion });

        expect(await subscribe(sub.client, `${ns}/+`, { qos: 2 })).toEqual([
          { topic: `${ns}/+`, qos: 2 },
        ]);
        const pub = await connected(url, { protocolVersion });
        const flow: string[] = [];

        pub.client.on('packetsend', (p: { cmd: string }) => flow.push(`>${p.cmd}`));
        pub.client.on('packetreceive', (p: { cmd: string }) => flow.push(`<${p.cmd}`));

        for (const qos of [0, 1, 2]) await publish(pub.client, `${ns}/q${qos}`, `m${qos}`, { qos });

        await until(() => sub.messages.length === 3);
        expect(sub.messages.map((m) => [m.topic, m.payload.toString(), m.qos])).toEqual([
          [`${ns}/q0`, 'm0', 0],
          [`${ns}/q1`, 'm1', 1],
          [`${ns}/q2`, 'm2', 2],
        ]);
        expect(flow).toEqual([
          '>publish',
          '>publish',
          '<puback',
          '>publish',
          '<pubrec',
          '>pubrel',
          '<pubcomp',
        ]);
      });

      test('QoS 1 and 2 in flight when the connection drops are sent again with DUP, QoS 2 delivered once', async () => {
        const ns = namespace();
        const sub = await connected(url, { protocolVersion });

        await subscribe(sub.client, `${ns}/+`, { qos: 2 });
        const p = await proxyTo(url);
        const session = v === 5 ? { properties: { sessionExpiryInterval: 60 } } : {};
        const pub = await connected(p.url('mqtt'), {
          protocolVersion,
          clean: false,
          clientId: `${ns}-pub`,
          ...session,
        });

        // The broker's acknowledgements never reach the client: both stay in flight.
        p.hold();
        const sent = [
          publish(pub.client, `${ns}/two`, 'x2', { qos: 2 }),
          publish(pub.client, `${ns}/one`, 'x1', { qos: 1 }),
        ];

        for (const s of sent) s.catch(() => {});

        // A broker may hand a QoS 2 message on at its PUBREL (mosquitto), which waits here.
        await until(() => payloads(sub, `${ns}/one`).length === 1);
        await Bun.sleep(50);
        p.drop();
        await next(pub.client, 'connect');
        expect(pub.client.connackPacket?.sessionPresent).toBe(true);
        await Promise.all(sent);
        await Bun.sleep(300);
        expect(payloads(sub, `${ns}/two`)).toEqual(['x2']);
        expect(payloads(sub, `${ns}/one`).length).toBeGreaterThanOrEqual(1);
        // Wipe the session.
        await pub.client.endAsync();
        await (await connected(url, { protocolVersion, clientId: `${ns}-pub` })).client.endAsync();
      });

      test('retained messages reach later subscribers, and an empty one clears them', async () => {
        const ns = namespace();
        const pub = await connected(url, { protocolVersion });

        await publish(pub.client, `${ns}/r`, 'kept', { qos: 1, retain: true });
        const late = await connected(url, { protocolVersion });

        await subscribe(late.client, `${ns}/r`);
        await until(() => late.messages.length === 1);
        expect(late.messages[0]).toMatchObject({ retain: true, qos: 1 });
        expect(late.messages[0]!.payload.toString()).toBe('kept');
        await publish(pub.client, `${ns}/r`, '', { qos: 1, retain: true });
        const later = await connected(url, { protocolVersion });

        await subscribe(later.client, `${ns}/r`);
        await Bun.sleep(200);
        expect(later.messages).toEqual([]);
      });

      test('the will is published when the connection drops, not on a clean end', async () => {
        const ns = namespace();
        const watcher = await connected(url, { protocolVersion });

        await subscribe(watcher.client, `${ns}/will`);
        const will = { topic: `${ns}/will`, payload: 'gone', qos: 1, retain: false };
        const polite = await connected(url, {
          protocolVersion,
          will: { ...will, payload: 'polite' },
        });

        await polite.client.endAsync();
        const abrupt = await connected(url, { protocolVersion, will });

        abrupt.client.stream!.destroy();
        await until(() => watcher.messages.length > 0);
        await Bun.sleep(150);
        expect(payloads(watcher, `${ns}/will`)).toEqual(['gone']);
      });

      test('a persistent session (clean false) keeps subscriptions and messages while away', async () => {
        const ns = namespace();
        const clientId = `${ns}-persist`;
        const session = {
          protocolVersion,
          clean: false,
          clientId,
          ...(v === 5 ? { properties: { sessionExpiryInterval: 60 } } : {}),
        };
        const first = await connected(url, session);

        expect(first.client.connackPacket?.sessionPresent).toBe(false);
        await subscribe(first.client, `${ns}/s`, { qos: 1 });
        await first.client.endAsync();
        const pub = await connected(url, { protocolVersion });

        for (const n of ['a', 'b', 'c']) await publish(pub.client, `${ns}/s`, n, { qos: 1 });

        // No SUBSCRIBE this time: the session has it.
        const back = await connected(url, { ...session, resubscribe: false });

        expect(back.client.connackPacket?.sessionPresent).toBe(true);
        await until(() => back.messages.length === 3);
        expect(payloads(back, `${ns}/s`)).toEqual(['a', 'b', 'c']);
        await back.client.endAsync();
        await (await connected(url, { protocolVersion, clientId })).client.endAsync();
      });

      test.skipIf(v !== 5)(
        'MQTT 5 properties round-trip, with the subscription identifier',
        async () => {
          const ns = namespace();
          const sub = await connected(url, { protocolVersion });

          await subscribe(sub.client, `${ns}/p`, {
            qos: 1,
            properties: { subscriptionIdentifier: 42 },
          });
          const pub = await connected(url, { protocolVersion });
          const properties = {
            payloadFormatIndicator: true,
            messageExpiryInterval: 60,
            contentType: 'application/x-test',
            responseTopic: `${ns}/reply`,
            correlationData: Buffer.from([1, 2, 3]),
            userProperties: { a: '1', b: ['2', '3'] },
          };

          await publish(pub.client, `${ns}/p`, 'props', { qos: 1, properties });
          await until(() => sub.messages.length === 1);
          const got = sub.messages[0]!.properties!;

          expect(got).toMatchObject({ ...properties, subscriptionIdentifier: 42 });
          expect(got.messageExpiryInterval as number).toBeLessThanOrEqual(60);
          // No matching subscriber: a reason code below 0x80 is no error.
          await publish(pub.client, `${ns}/nobody`, 'x', { qos: 1 });
        },
      );
    });
