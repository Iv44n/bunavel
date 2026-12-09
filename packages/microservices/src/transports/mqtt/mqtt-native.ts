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
 * (and a request its `replyTo`), whatever the protocol version. With a codec other than JSON,
 * over MQTT 5 it also carries the request/response properties (Response Topic, Correlation
 * Data), the codec's Content Type and the `bv-wire` user property, so a codec mismatch is told
 * apart from a bad message. JSON goes without them (MQTT 5 properties cost as much as a third
 * of a broker round trip in mqtt.js): a JSON message is read by every native side, and one with
 * the marker that a side with another codec can't read is refused by its envelope.
 */
export const MQTT_DEFAULT_REPLY_PREFIX = 'bv';
/**
 * The protocol version a native side connects with unless told: MQTT 3.1.1 with JSON (its
 * messages carry no MQTT 5 property, and mqtt.js handles 3.1.1 packets faster), MQTT 5 with
 * another codec (its content type tells a mismatch apart at once).
 */
export const nativeProtocolVersion = (codec: Codec): 4 | 5 => (codec === jsonCodec ? 4 : 5);

/** The envelope keys of the native wire. */
const MARK = 'bv';
const REPLY_TO = 'replyTo';

/**
 * A client's reply id: 72 random bits, 12 characters (a UUID's 36 would go in every request
 * and reply for nothing).
 */
export const replyId = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(9))).toString('base64url');

/** A client's own reply topic. */
export const clientReplyTopic = (prefix: string, id: string): string => `${prefix}/r/${id}`;

/** Whether a server may publish replies on `topic`: a client reply topic under `prefix`. */
export const isReplyTopic = (prefix: string, topic: unknown): topic is string =>
  typeof topic === 'string' && topic.startsWith(`${prefix}/r/`) && topic.length > prefix.length + 3;

/** The envelope of a native request or event (`replyTo`: a request's reply topic). */
export const nativeEnvelope = (packet: object, replyTo?: string): Record<string, unknown> =>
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

/** Whether a decoded message carries the native marker in its envelope. */
const isMarked = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && (value as Record<string, unknown>)[MARK] === 1;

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
    if (!isMarked(value)) return { value, reading: { kind: 'nest', codec: jsonCodec } };
    // A native JSON message (unmarked by properties) to a side with another codec.
    const { id, [REPLY_TO]: replyTo } = value;
    const reason = `MQTT: a message encoded as "${jsonCodec.contentType}"; this side's codec "${wire.codec.name}" reads "${wire.codec.contentType}"`;
    return {
      value: undefined,
      reading: { kind: 'refused', reason },
      replyTo: props?.responseTopic ?? replyTo,
      correlationData: correlationData ?? (typeof id === 'string' ? Buffer.from(id) : undefined),
    };
  }
  if (!isMarked(value)) return { value, reading: { kind: 'nest', codec: jsonCodec } };
  // Taken off in place: the value was just decoded, nothing else holds it.
  const replyTo = value[REPLY_TO];
  delete value[MARK];
  delete value[REPLY_TO];
  return {
    value,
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
  const encoded = encodeRecord(nativeEnvelope(packet, replyTo), 'data', userProperties, codec);
  if (!v5 || codec === jsonCodec) return encoded;
  const extra = replyTo
    ? { responseTopic: replyTo, correlationData: Buffer.from('id' in packet ? packet.id : '') }
    : {};
  return { body: encoded.body, options: nativeProperties(encoded.options, codec, extra) };
}
