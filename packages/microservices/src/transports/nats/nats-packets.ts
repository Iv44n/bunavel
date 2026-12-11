import type { Codec } from '../../interfaces/codec.interface';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { OutgoingEvent, OutgoingRequest } from '../../interfaces/transport.interface';
import type { Encoded } from './nats-held';
import { ownBytes } from '../../wire/codec-io';
import { markEnvelope } from '../../wire/wire-marker';
import { NatsRecord } from './nats-record';

/**
 * The packet encoded, a NatsRecord's headers apart (they travel as NATS headers); `marked`:
 * with the envelope marker (the native wire with JSON).
 */
export function encodeOutgoing(
  packet: OutgoingRequest | OutgoingEvent,
  codec: Codec,
  marked = false,
): Encoded {
  const record = packet.data instanceof NatsRecord ? packet.data : undefined;
  const out = record ? { ...packet, data: record.data } : packet;
  // Bytes are copied: a request may wait in the held queue while disconnected.
  const body = ownBytes(codec.encode(marked ? markEnvelope(out) : out));

  return { pattern: packet.pattern, body, headers: record?.headers };
}

// How @nestjs/microservices' NATS (de)serializers read packets, so both sides agree on odd
// messages.

// `flow` marks the first item of a stream paced by its client (only one that asked has it).
const REPLY_KEYS = new Set(['id', 'err', 'response', 'isDisposed', 'status', 'flow']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Only reply keys, among them an id and a response, an error or the end of a stream. */
export function isNestReply(value: unknown): boolean {
  if (!isRecord(value) || value.id === undefined) return false;

  const keys = Object.keys(value);

  if (keys.some((key) => !REPLY_KEYS.has(key))) return false;

  return value.response !== undefined || value.err !== undefined || value.isDisposed !== undefined;
}

/**
 * A received message as a packet routed to the subscription it came on (so a `time.*`
 * handler gets `time.us`). A message that isn't a packet (neither pattern nor data:
 * another system published it) is an event whose data is the whole message.
 */
export function toRequest(
  value: unknown,
  route: string,
): {
  pattern: string;
  data: unknown;
  id?: unknown;
  credit?: unknown;
  headers?: Record<string, string>;
} {
  if (isRecord(value) && (value.pattern !== undefined || value.data !== undefined)) {
    // The trace context and request id a bunavel client added (see ReadPacket.headers).
    const headers = isRecord(value.headers) ? (value.headers as Record<string, string>) : undefined;

    if (value.id === undefined) return { pattern: route, data: value.data, headers };

    const request = { pattern: route, data: value.data, id: value.id, headers };

    // A client pacing a streamed reply (see ReadPacket.credit).
    return value.credit === undefined ? request : { ...request, credit: value.credit };
  }

  return { pattern: route, data: value };
}

/**
 * A reply as a packet. One that isn't a packet (a responder of another system) is the
 * whole response.
 */
export function toReply(value: unknown): WritePacket {
  if (isRecord(value)) {
    const keys = Object.keys(value);

    if (keys.length > 0 && keys.every((key) => REPLY_KEYS.has(key))) return value as WritePacket;
  }

  return { response: value, isDisposed: true };
}

/** Whether a subscription subject matches a subject: `*` is one token, a final `>` the rest. */
export function matchSubject(pattern: string, subject: string): boolean {
  const want = pattern.split('.');
  const got = subject.split('.');

  for (let i = 0; i < want.length; i++) {
    if (want[i] === '>') return got.length > i;

    if (want[i] !== '*' && want[i] !== got[i]) return false;
  }

  return want.length === got.length;
}
