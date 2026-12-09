import type { MqttTransportOptions } from '../../interfaces/mqtt-options.interface';
import type { ResolvedWire } from '../../wire/resolve-wire';

/**
 * The protocol version a server or client connects with unless told: MQTT 5 on the native
 * wire, whatever the codec (a codec's content type tells a mismatch apart at once, and on
 * bunavel's client MQTT 5 costs no more than 3.1.1), and MQTT 3.1.1 on the 'nest' wire, for
 * interop with `@nestjs/microservices` servers.
 */
export function protocolVersionOf(options: MqttTransportOptions, wire: ResolvedWire): 3 | 4 | 5 {
  return options.protocolVersion ?? (wire.wire === 'native' ? 5 : 4);
}
