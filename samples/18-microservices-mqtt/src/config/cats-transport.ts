import {
  Transport,
  type MqttClientOptions,
  type MqttMicroserviceOptions,
} from 'bunavel/microservices';
// Registers Transport.MQTT. Both the service and the HTTP app's client import this file.
import 'bunavel/microservices/mqtt';

/** Read when called, so a test can point both sides at its own broker. */
function url() {
  return process.env.MQTT_URL ?? 'mqtt://localhost:1883';
}

export function catsServerOptions(): MqttMicroserviceOptions {
  return {
    transport: Transport.MQTT,
    // QoS 1: at-least-once delivery while connected. The session is clean, so the broker keeps
    // nothing for the service across a reconnect.
    options: { url: url(), subscribeOptions: { qos: 1 } },
  };
}

export function catsClientOptions(): MqttClientOptions {
  return { transport: Transport.MQTT, options: { url: url() }, timeout: 5_000 };
}
