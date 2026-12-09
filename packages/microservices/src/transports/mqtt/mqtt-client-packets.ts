import type {
  MqttPublishOptions,
  MqttTransportOptions,
} from '../../interfaces/mqtt-options.interface';
import type {
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import type { ResolvedWire } from '../../wire/resolve-wire';
import { encodeNative, nativeProtocolVersion } from './mqtt-native';
import type { MqttClient } from './mqtt-package';
import { encodeRecord } from './mqtt-record';
import type { ReplyTopics } from './mqtt-reply-topics';

/** A request, from send() until its last reply. */
export interface Pending {
  handler: ReplyHandler;
  pattern: string;
  /** A reply packet arrived. */
  replied: boolean;
  /** Where its replies come. */
  replyTo: string;
  /** Written to the connection: a lost connection may have lost its reply. */
  sent: boolean;
  /** The reply topics it counts on, once it retained its own. */
  replies?: ReplyTopics;
}

export interface Connection {
  client: MqttClient;
  replies: ReplyTopics;
}

/** The protocol version a client connects with (see nativeProtocolVersion). */
export function clientProtocolVersion(
  options: MqttTransportOptions,
  wire: ResolvedWire,
): 3 | 4 | 5 {
  if (options.protocolVersion !== undefined) return options.protocolVersion;
  return wire.wire === 'native' ? nativeProtocolVersion(wire.codec) : 4;
}

/**
 * The packet as published: as it is on the 'nest' wire; on the native one in its envelope,
 * with the MQTT 5 properties over MQTT 5 (a request's `replyTo` as its Response Topic).
 */
export function encodeOutgoing(
  options: MqttTransportOptions,
  wire: ResolvedWire,
  packet: OutgoingRequest | OutgoingEvent,
  replyTo?: string,
): { body: string | Buffer; options: MqttPublishOptions } {
  const { codec } = wire;
  if (wire.wire !== 'native')
    return encodeRecord({ ...packet }, 'data', options.userProperties, codec);
  const v5 = clientProtocolVersion(options, wire) === 5;
  return encodeNative(packet, replyTo, codec, options.userProperties, v5);
}
