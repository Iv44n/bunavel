import type { Codec } from '../../interfaces/codec.interface';
import type { MqttPublishOptions } from '../../interfaces/mqtt-options.interface';
import type { OutgoingEvent, OutgoingRequest } from '../../interfaces/transport.interface';
import { decodeBytes, decodeOrText } from '../../wire/codec-io';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import { encodeRecord } from './mqtt-record';
import { isPublishTopic } from './mqtt-wire';
import {
  readMarker,
  WIRE_HEADER,
  WIRE_VERSION,
  type Readable,
  type Reading,
} from '../../wire/wire-marker';
import type { WritePacket } from '../../interfaces/packet.interface';
import { ReplySerializationError } from '../../server/reply-errors';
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

/**
 * Whether a server may publish replies on `topic`: a client reply topic under `prefix`, and a
 * topic name (no wildcard or U+0000, not too long: the broker would drop the connection).
 */
export const isReplyTopic = (prefix: string, topic: unknown): topic is string =>
  typeof topic === 'string' &&
  topic.startsWith(`${prefix}/r/`) &&
  topic.length > prefix.length + 3 &&
  isPublishTopic(topic);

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
export const isMarked = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && (value as Record<string, unknown>)[MARK] === 1;

const fatalUtf8 = new TextDecoder('utf-8', { fatal: true });

/** The body as text, or undefined when it isn't valid UTF-8. */
function utf8Text(payload: Buffer): string | undefined {
  try {
    return fatalUtf8.decode(payload);
  } catch {
    return undefined;
  }
}

/** A body decoded with `codec`; throws when it isn't (JSON too: no fallback to the text). */
const decodeStrict = (codec: Codec, payload: Buffer): unknown =>
  codec === jsonCodec ? JSON.parse(payload.toString()) : decodeBytes(codec, payload);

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
 * back to JSON for a peer on the 'nest' wire, and, with the JSON codec, to plain text; refused
 * when it is none of them), and native when its envelope carries the marker, which is then
 * taken off with `replyTo`.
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
    value = decodeStrict(wire.codec, payload);
  } catch {
    try {
      value = decodeStrict(jsonCodec, payload);
    } catch {
      // Another system's plain text, read as the 'nest' wire reads it (JSON's fallback).
      const text = wire.codec === jsonCodec ? utf8Text(payload) : undefined;
      if (text !== undefined) return { value: text, reading: { kind: 'nest', codec: jsonCodec } };
      // Neither: likely another codec's message (over MQTT 3.1.1 its content type doesn't
      // arrive), not run with garbled data.
      const accepted =
        wire.codec === jsonCodec
          ? `${jsonCodec.contentType} nor UTF-8 text`
          : `${wire.codec.contentType} (this side's codec "${wire.codec.name}") nor ${jsonCodec.contentType}`;
      return {
        value: undefined,
        reading: {
          kind: 'refused',
          reason: `MQTT: a message that is not ${accepted}, from a peer with another codec or not of this wire (binary payloads of other publishers need a codec that decodes them, or wire: 'nest')`,
        },
        replyTo: props?.responseTopic,
        correlationData,
      };
    }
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

/**
 * A reply as published to a request read so: a native one in the native envelope (with the
 * MQTT 5 properties over MQTT 5, unless JSON), one of the 'nest' wire in its format. Throws
 * ReplySerializationError.
 */
export function encodeReply(
  out: WritePacket,
  reading: Readable,
  v5: boolean,
  correlationData?: Buffer,
): { body: string | Buffer; options: MqttPublishOptions } {
  const native = reading.kind === 'native';
  let encoded: ReturnType<typeof encodeRecord>;
  try {
    const packet = native ? nativeEnvelope(out) : (out as Record<string, unknown>);
    encoded = encodeRecord(packet, 'response', undefined, reading.codec);
  } catch (error) {
    throw new ReplySerializationError(error);
  }
  // JSON goes without MQTT 5 properties (see above).
  if (native && v5 && reading.codec !== jsonCodec)
    encoded.options = nativeProperties(encoded.options, reading.codec, { correlationData });
  return encoded;
}
