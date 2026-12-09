import type { Codec } from '../../interfaces/codec.interface';
import type { WritePacket } from '../../interfaces/packet.interface';
import { encodeValue, FLOW_HEADER, markerHeaders } from './kafka-marker';
import { KafkaHeaders } from './kafka.constants';
import type { KafkaMessage } from './kafka-parser';
import type { ProducedMessage } from './kafka-package';

/** A record to send. */
export interface OutgoingRecord {
  key?: string | Buffer | null;
  value: string | Buffer | null;
  headers: Record<string, unknown>;
  partition?: number;
  timestamp?: string | number;
}

// The fields of a Kafka message: an object with any other own key is data, not a record.
const RECORD_FIELDS = new Set(['key', 'value', 'headers', 'partition', 'timestamp']);
// Each header value (a repeated header has several) is a header of its own on the wire.
const MAX_HEADER_VALUES = 10_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isPlainObject = (v: unknown): boolean => {
  if (!isObject(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === null || proto === Object.prototype;
};

/**
 * Data that looks like a record (`{ key?, value?, headers?,
 * partition?, timestamp? }` with a key or a value, and nothing else) is sent as that record,
 * anything else as a record's value. On the 'nest' wire objects and arrays are sent as JSON;
 * numbers, booleans and other values as their `toString()` (so `42` arrives as `"42"`);
 * undefined as null. With `codec` (the native wire) the value is the codec's encoding, read
 * back exactly as it was, and the record carries the native marker.
 */
export function serializeRecord(data: unknown, codec?: Codec): OutgoingRecord {
  const isRecord =
    isObject(data) &&
    ('key' in data || 'value' in data) &&
    Object.keys(data).every((field) => RECORD_FIELDS.has(field));
  const record = (isRecord ? data : { value: data }) as Record<string, unknown>;
  const headers =
    isObject(record.headers) && !Array.isArray(record.headers)
      ? (record.headers as Record<string, unknown>)
      : {};
  let values = 0;
  for (const value of Object.values(headers)) values += Array.isArray(value) ? value.length : 1;
  if (values > MAX_HEADER_VALUES)
    throw new Error(
      `The number of Kafka header values (${values}) exceeds the maximum allowed (${MAX_HEADER_VALUES})`,
    );
  const value = codec ? encodeValue(codec, record.value) : encode(record.value);
  const marker = codec ? markerHeaders(codec) : undefined;
  const out: OutgoingRecord = { ...record, headers: { ...headers, ...marker }, value };
  if (record.key !== null && record.key !== undefined) out.key = encode(record.key);
  return out;
}

export function encode(value: unknown): string | Buffer | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' || Buffer.isBuffer(value)) return value;
  if (
    isPlainObject(value) ||
    Array.isArray(value) ||
    (value as { toString: unknown }).toString === Object.prototype.toString
  )
    return JSON.stringify(value);
  return String(value);
}

/** One header value as platformatic sends it. */
function headerValue(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return toBuffer(typeof value === 'string' ? value : (encode(value) ?? ''));
}

// platformatic's producer, without serializers, writes Buffers only.
const toBuffer = (value: string | Buffer): Buffer =>
  Buffer.isBuffer(value) ? value : Buffer.from(value);

/**
 * The record as platformatic's producer takes it. A repeated header (an array of values)
 * can't be sent as several headers through platformatic's Map: its values are joined with
 * commas.
 */
export function toProduced(topic: string, record: OutgoingRecord): ProducedMessage {
  const headers = new Map<Buffer, Buffer>();
  for (const [name, value] of Object.entries(record.headers)) {
    if (value === undefined) continue;
    headers.set(
      Buffer.from(name),
      Array.isArray(value)
        ? Buffer.from(value.map((v) => headerValue(v).toString()).join(','))
        : headerValue(value),
    );
  }
  const out: ProducedMessage = {
    topic,
    value: record.value === null ? null : toBuffer(record.value),
    headers,
  };
  if (record.key !== null && record.key !== undefined) out.key = toBuffer(record.key);
  if (typeof record.partition === 'number') out.partition = record.partition;
  if (record.timestamp !== undefined && record.timestamp !== null)
    out.timestamp = BigInt(record.timestamp);
  return out;
}

/** A reply record as a packet for ClientProxy. */
export function deserializeReply(message: KafkaMessage, id: string): WritePacket {
  const h = message.headers;
  const flow = h[FLOW_HEADER];
  if (typeof flow === 'string' && h[KafkaHeaders.NEST_IS_DISPOSED] === undefined)
    return { id, response: message.value, isDisposed: false, flow };
  if (h[KafkaHeaders.NEST_ERR] !== undefined)
    return { id, err: h[KafkaHeaders.NEST_ERR], isDisposed: true };
  if (h[KafkaHeaders.NEST_IS_DISPOSED] !== undefined) {
    // A record can't leave its value out: the one that only completes a stream has a null.
    if (h[KafkaHeaders.NEST_NO_RESPONSE] !== undefined) return { id, isDisposed: true };
    return { id, response: message.value, isDisposed: true };
  }
  return { id, response: message.value, isDisposed: false };
}

/** A reply packet as a record for the reply topic. */
export function replyRecord(
  packet: WritePacket,
  correlationId: string,
  replyPartition: string | null,
  /** The native wire's codec, when the request came on it. */
  codec?: Codec,
): OutgoingRecord {
  const record = serializeRecord(packet.response, codec);
  // Copied from a request (an echo), a reply topic would make the reply read as a request.
  delete record.headers[KafkaHeaders.REPLY_TOPIC];
  delete record.headers[KafkaHeaders.REPLY_PARTITION];
  if (replyPartition !== null) record.partition = Number.parseFloat(replyPartition);
  record.headers[KafkaHeaders.CORRELATION_ID] = Buffer.from(correlationId);
  if (packet.err)
    record.headers[KafkaHeaders.NEST_ERR] = Buffer.from(
      typeof packet.err === 'object' ? JSON.stringify(packet.err) : String(packet.err),
    );
  // Native: a paced stream's first item names where its credit goes (the value is the data).
  if (codec && typeof packet.flow === 'string') record.headers[FLOW_HEADER] = packet.flow;
  if (packet.isDisposed) {
    record.headers[KafkaHeaders.NEST_IS_DISPOSED] = Buffer.alloc(1);
    // A completion sent on its own: its null value is no response.
    if (!('response' in packet) && !packet.err)
      record.headers[KafkaHeaders.NEST_NO_RESPONSE] = Buffer.alloc(1);
  }
  return record;
}
