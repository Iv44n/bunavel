import type { Codec } from '../../interfaces/codec.interface';
import type { MqttPublishOptions } from '../../interfaces/mqtt-options.interface';
import type { OutgoingEvent, OutgoingRequest } from '../../interfaces/transport.interface';
import { decodeOrText } from '../../wire/codec-io';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import { encodeRecord } from './mqtt-record';
import { readMarker, WIRE_HEADER, WIRE_VERSION, type Reading } from '../../wire/wire-marker';
import type { MqttPacket } from './mqtt-package';

/**
 * The MQTT native wire. A client has one reply topic of its own, `<replyPrefix>/r/<id>`, so
 * replies reach the requester only. Every native message's envelope carries the marker `bv: 1`
 * (and a request its `replyTo`), whatever the protocol version; over MQTT 5 it also carries
 * the request/response properties (Response Topic, Correlation Data), the codec's Content
 * Type and the `bv-wire` user property, so a codec mismatch is told apart from a bad message.
 */
export const MQTT_DEFAULT_REPLY_PREFIX = 'bv';
/** The envelope keys of the native wire. */
const MARK = 'bv';
const REPLY_TO = 'replyTo';

/** A client's own reply topic. */
export const clientReplyTopic = (prefix: string, id: string): string => `${prefix}/r/${id}`;

/** Whether a server may publish replies on `topic`: a client reply topic under `prefix`. */
export const isReplyTopic = (prefix: string, topic: unknown): topic is string =>
  typeof topic === 'string' && topic.startsWith(`${prefix}/r/`) && topic.length > prefix.length + 3;

/** The envelope of a native request or event (`replyTo`: a request's reply topic). */
export const nativeEnvelope = (
  packet: Record<string, unknown>,
  replyTo?: string,
): Record<string, unknown> =>
  replyTo === undefined ? { ...packet, [MARK]: 1 } : { ...packet, [MARK]: 1, [REPLY_TO]: replyTo };

/** Publish options with the native wire's MQTT 5 properties: its marker, codec and `extra`. */
export function nativeProperties(
  options: MqttPublishOptions,
  codec: Codec,
  extra: { responseTopic?: string; correlationData?: Buffer } = {},
): MqttPublishOptions {
  const properties = options.properties ?? {};
  return {
    ...options,
    properties: {
      ...properties,
      ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined)),
      contentType: codec.contentType,
      userProperties: { ...properties.userProperties, [WIRE_HEADER]: WIRE_VERSION },
    },
  };
}

/** A message as read: its value, how it was read, and where a request's replies go. */
export interface ReadMessage {
  value: unknown;
  reading: Reading;
  /** A native request's reply topic (unchecked), and its Correlation Data. */
  replyTo?: unknown;
  correlationData?: Buffer;
}

/**
 * Reads a message. On the 'nest' wire as JSON (or its text). On the native one: refused when
 * its MQTT 5 marker names another codec or version; else decoded with the codec (falling
 * back to JSON, or the text, for a peer on the 'nest' wire), and native when its envelope
 * carries the marker, which is then taken off with `replyTo`.
 */
export function readMqtt(wire: ResolvedWire, payload: Buffer, packet?: MqttPacket): ReadMessage {
  const props = packet?.properties;
  const correlationData = props?.correlationData as Buffer | undefined;
  if (wire.wire === 'nest')
    return { value: decodeOrText(jsonCodec, payload), reading: { kind: 'nest', codec: jsonCodec } };
  const version = props?.userProperties?.[WIRE_HEADER];
  const marked = readMarker(
    Array.isArray(version) ? version[0] : version,
    props?.contentType,
    wire.codec,
    'MQTT',
  );
  if (marked.kind === 'refused')
    return { value: undefined, reading: marked, replyTo: props?.responseTopic, correlationData };
  let value: unknown;
  try {
    value = decodeOrText(wire.codec, payload);
  } catch {
    value = decodeOrText(jsonCodec, payload);
    return { value, reading: { kind: 'nest', codec: jsonCodec } };
  }
  if (typeof value !== 'object' || value === null || (value as Record<string, unknown>)[MARK] !== 1)
    return { value, reading: { kind: 'nest', codec: jsonCodec } };
  const { [MARK]: _mark, [REPLY_TO]: replyTo, ...rest } = value as Record<string, unknown>;
  return {
    value: rest,
    reading: { kind: 'native', codec: wire.codec },
    replyTo: props?.responseTopic ?? replyTo,
    correlationData,
  };
}

/**
 * A request or event as a native client publishes it: in the native envelope (a request with
 * its `replyTo`), and over MQTT 5 with the native properties (a request's Response Topic and
 * Correlation Data, its id).
 */
export function encodeNative(
  packet: OutgoingRequest | OutgoingEvent,
  replyTo: string | undefined,
  codec: Codec,
  userProperties: Record<string, string | string[]> | undefined,
  v5: boolean,
): { body: string | Buffer; options: MqttPublishOptions } {
  const encoded = encodeRecord(
    nativeEnvelope({ ...packet }, replyTo),
    'data',
    userProperties,
    codec,
  );
  if (!v5) return encoded;
  const extra = replyTo
    ? { responseTopic: replyTo, correlationData: Buffer.from('id' in packet ? packet.id : '') }
    : {};
  return { body: encoded.body, options: nativeProperties(encoded.options, codec, extra) };
}
