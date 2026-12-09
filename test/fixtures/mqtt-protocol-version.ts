/**
 * Preload: the MQTT servers and clients connect with MQTT_PROTOCOL_VERSION unless told a
 * version, so the suites run over the versions the defaults don't pick: with 4, those with
 * another codec than JSON (MQTT 5 by default) over MQTT 3.1.1; with 5, the rest over MQTT 5.
 *
 *   MQTT_PROTOCOL_VERSION=4 bun test --preload ./test/fixtures/mqtt-protocol-version.ts test/microservices-mqtt
 */
import { mock } from 'bun:test';
import type { MqttTransportOptions } from '../../packages/microservices/src/interfaces/mqtt-options.interface';

const version = Number(process.env.MQTT_PROTOCOL_VERSION);
if (version !== 4 && version !== 5) throw new Error('MQTT_PROTOCOL_VERSION must be 4 or 5');

mock.module('../../packages/microservices/src/transports/mqtt/mqtt-protocol', () => ({
  protocolVersionOf: (options: MqttTransportOptions) => options.protocolVersion ?? version,
}));
