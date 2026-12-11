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
import { encodeNative } from './mqtt-native';
import type { MqttClient } from './mqtt-package';
import { protocolVersionOf } from './mqtt-protocol';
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

/**
 * The packet as published: as it is on the 'nest' wire; on the native one in its envelope
 * (see encodeNative).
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

  const v5 = protocolVersionOf(options, wire) === 5;

  return encodeNative(packet, replyTo, codec, options.userProperties, v5);
}
