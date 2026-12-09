// The MQTT transport. Importing this module registers it for `Transport.MQTT`; it uses bunavel's
// own MQTT client, or the optional peer mqtt.
import { Transport } from './microservices.constants';
import { MqttClientTransport } from './transports/mqtt/mqtt-client';
import { MqttServerTransport } from './transports/mqtt/mqtt-server';
import { registerTransport } from './transports/transport-registry';

registerTransport(Transport.MQTT, {
  server: (options, logger) => new MqttServerTransport(options.options ?? {}, logger, options),
  client: (options) => new MqttClientTransport(options.options, options),
});

export { MqttServerTransport, MqttClientTransport };
