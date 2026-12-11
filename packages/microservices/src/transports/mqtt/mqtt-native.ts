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
 * replies reach the requester only. A native request or event carries the marker `bv` in its
 * envelope, whatever the protocol version: a request's reply topic (`bv: 'b/r/<id>'`), else
 * `1`. With a codec other than JSON, over MQTT 5 a request's reply topic is its Response
 * Topic as well (a broker drops that for a 3.1.1 subscriber, the marker stays), and every
 * message carries Correlation Data, the
 * codec's Content Type and the `bv-wire` user property, so a codec mismatch is told apart from
 * a bad message. JSON goes without MQTT 5 properties (see replyInProperty): a JSON message is
 * read by every native side, and one with the marker that a side with another codec can't
 * read is refused by its envelope. Replies carry no marker in their envelope: they come on a
 * client's own topic, and a client of either wire reads them.
 */
export const MQTT_DEFAULT_REPLY_PREFIX = 'b';
/** The envelope key of the native marker, whose value is a request's reply topic, or 1. */
const MARK = 'bv';

/**
 * A client's reply id: 48 random bits, 8 characters. Ids only need to differ between the
 * clients connected at once, and two that don't still get their own replies right (replies
 * are matched by request id; each just sees the other's too): with 10 000 clients connected
 * at once, the chance that any two share an id is 2 in 10^7.
 */
export const replyId = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString('base64url');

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

/**
 * The envelope of a native request or event: the marker holds a request's reply topic
 * (`replyTo`, when it goes in the body), else 1.
 */
export const nativeEnvelope = (packet: object, replyTo?: string): Record<string, unknown> => ({
  ...packet,
  [MARK]: replyTo ?? 1,
});

/**
 * Whether a native request also carries its reply topic as its MQTT 5 Response Topic (and the
 * native properties): over MQTT 5 with a codec other than JSON, whose messages carry MQTT 5
 * properties anyway. The marker holds it too: a broker drops the Response Topic for a server
 * subscribed over 3.1.1. A JSON message carries none, on either client: the Response Topic is
 * 2 bytes bigger than the marker holding the topic, and measured slower on every broker and
 * client tried (EMQX: 4 to 27% fewer requests a second; Mosquitto: even on bunavel's client,
 * 5% fewer on mqtt.js at 64 in flight). Encoding and decoding it costs bunavel's client about
 * 0.1 µs a message, mqtt.js about 0.4 µs.
 */
export const replyInProperty = (v5: boolean, codec: Codec): boolean => v5 && codec !== jsonCodec;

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

/** The native marker of a decoded message's envelope (`bv`: a reply topic, or 1), if any. */
function markOf(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;

  const mark = (value as Record<string, unknown>)[MARK];

  return mark === 1 || typeof mark === 'string' ? mark : undefined;
}

/** A marked envelope's reply topic: the marker's own value (a request's, in the body). */
const replyOf = (mark: unknown): string | undefined =>
  typeof mark === 'string' ? mark : undefined;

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
 * taken off. A request's reply topic is its Response Topic, else the one its envelope names.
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

    const mark = markOf(value);

    if (mark === undefined) return { value, reading: { kind: 'nest', codec: jsonCodec } };

    // A native JSON message (unmarked by properties) to a side with another codec.
    const envelope = value as Record<string, unknown>;
    const id = envelope.id;
    const reason = `MQTT: a message encoded as "${jsonCodec.contentType}"; this side's codec "${wire.codec.name}" reads "${wire.codec.contentType}"`;

    return {
      value: undefined,
      reading: { kind: 'refused', reason },
      replyTo: props?.responseTopic ?? replyOf(mark),
      correlationData: correlationData ?? (typeof id === 'string' ? Buffer.from(id) : undefined),
    };
  }

  const mark = markOf(value);

  if (mark === undefined) return { value, reading: { kind: 'nest', codec: jsonCodec } };

  // Taken off in place: the value was just decoded, nothing else holds it.
  const envelope = value as Record<string, unknown>;
  const replyTo = replyOf(mark);

  delete envelope[MARK];

  return {
    value,
    reading: { kind: 'native', codec: wire.codec },
    replyTo: props?.responseTopic ?? replyTo,
    correlationData,
  };
}

/**
 * A request or event as a native client publishes it, in the native envelope. A request's
 * reply topic goes in the envelope's marker, and also (see replyInProperty) as its MQTT 5
 * Response Topic, with the native properties (a request's Correlation Data: its id).
 */
export function encodeNative(
  packet: OutgoingRequest | OutgoingEvent,
  replyTo: string | undefined,
  codec: Codec,
  userProperties: Record<string, string | string[]> | undefined,
  v5: boolean,
): { body: string | Buffer; options: MqttPublishOptions } {
  const property = replyInProperty(v5, codec);
  const envelope = nativeEnvelope(packet, replyTo);
  const encoded = encodeRecord(envelope, 'data', userProperties, codec);

  if (!property) return encoded;

  const extra = replyTo
    ? { responseTopic: replyTo, correlationData: Buffer.from('id' in packet ? packet.id : '') }
    : {};

  return { body: encoded.body, options: nativeProperties(encoded.options, codec, extra) };
}

/**
 * A reply as published to a request read so: a native one with its codec (and the MQTT 5
 * properties over MQTT 5, unless JSON), one of the 'nest' wire in its format. Neither is marked
 * in its envelope: it comes on the requester's own topic, and a client of either wire reads it.
 * Throws ReplySerializationError.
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
    encoded = encodeRecord(out as Record<string, unknown>, 'response', undefined, reading.codec);
  } catch (error) {
    throw new ReplySerializationError(error);
  }

  // JSON goes without MQTT 5 properties (see above).
  if (native && v5 && reading.codec !== jsonCodec)
    encoded.options = nativeProperties(encoded.options, reading.codec, { correlationData });

  return encoded;
}
