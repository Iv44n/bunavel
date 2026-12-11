/**
 * A persistent MQTT session (`clean: false`): over MQTT 5 the transports ask for a Session
 * Expiry Interval, so the broker keeps the session after the connection ends and a client
 * that comes back with its id finds it (`sessionPresent`). Needs TEST_MQTT_URL.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { jsonCodec } from '../packages/microservices/src/wire/json-codec';
import {
  endClient,
  firstConnect,
  openMqtt,
  type MqttClient,
} from '../packages/microservices/src/transports/mqtt/mqtt-package';
import { protocolVersionOf } from '../packages/microservices/src/transports/mqtt/mqtt-protocol';
import {
  PERSISTENT_SESSION_EXPIRY,
  withSessionExpiry,
} from '../packages/microservices/src/transports/mqtt/mqtt-session-expiry';
import { MQTT_URL } from './fixtures/mqtt-helpers';

const opened: MqttClient[] = [];

afterEach(async () => {
  for (const c of opened.splice(0)) await endClient(c, true).catch(() => {});
});

describe('MQTT persistent sessions', () => {
  test('clean: false over MQTT 5 asks for a Session Expiry Interval unless one is given', () => {
    const persistent: Record<string, unknown> = { protocolVersion: 5, clean: false };

    expect(withSessionExpiry(persistent)).toEqual({
      protocolVersion: 5,
      clean: false,
      properties: { sessionExpiryInterval: PERSISTENT_SESSION_EXPIRY },
    });
    const given = { protocolVersion: 5, clean: false, properties: { sessionExpiryInterval: 60 } };

    expect(withSessionExpiry(given)).toBe(given);

    for (const options of [
      { protocolVersion: 4, clean: false },
      { protocolVersion: 5 },
      { protocolVersion: 5, clean: true },
    ])
      expect(withSessionExpiry(options)).toBe(options);
  });

  test.skipIf(!MQTT_URL)('a client coming back with its id finds its session', async () => {
    // The version the transports default to on the native wire (the preload may change it).
    const protocolVersion = protocolVersionOf({}, { wire: 'native', codec: jsonCodec });
    const clientId = `bvsess${crypto.randomUUID().slice(0, 8)}`;

    const open = async () => {
      const c = await openMqtt({ url: MQTT_URL, clean: false, clientId }, { protocolVersion });

      opened.push(c);
      await firstConnect(c, 1, () => undefined);

      return c;
    };

    const first = await open();

    await new Promise<void>((resolve, reject) =>
      first.subscribe(`${clientId}/t`, { qos: 1 }, (e) => (e ? reject(e) : resolve())),
    );
    await endClient(first, false);
    const again = await open();

    expect(again.connackPacket?.sessionPresent).toBe(true);
    // Clean up the session on the broker.
    await endClient(again, false);
    const clean = await openMqtt({ url: MQTT_URL, clean: true, clientId }, { protocolVersion });

    opened.push(clean);
    await firstConnect(clean, 1, () => undefined);
  });
});
