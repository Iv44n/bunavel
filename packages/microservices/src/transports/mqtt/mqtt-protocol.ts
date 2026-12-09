import type { MqttTransportOptions } from '../../interfaces/mqtt-options.interface';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';

/**
 * The protocol version a server or client connects with unless told. On the native wire:
 * MQTT 3.1.1 with JSON (its messages carry no MQTT 5 property, and mqtt.js handles 3.1.1
 * packets faster), MQTT 5 with another codec (its content type tells a mismatch apart at
 * once). On the 'nest' wire MQTT 3.1.1, for interop with `@nestjs/microservices` servers.
 */
export function protocolVersionOf(options: MqttTransportOptions, wire: ResolvedWire): 3 | 4 | 5 {
  if (options.protocolVersion !== undefined) return options.protocolVersion;
  return wire.wire === 'native' && wire.codec !== jsonCodec ? 5 : 4;
}
