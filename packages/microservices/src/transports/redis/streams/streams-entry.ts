import type { TextCodec } from '../../../interfaces/codec.interface';
import { codecLabel } from '../../../wire/codec-io';
import { isReplyChannel } from './streams-keys';

/** A request or event packet as an entry's fields carry it. */
export type EntryPacket =
  | {
      pattern: unknown;
      data: unknown;
      id: string | undefined;
      credit?: number;
      headers?: Record<string, string>;
    }
  | { pattern: unknown; data: unknown; headers?: Record<string, string> };

/**
 * An entry's message (`d`, encoded with `codec`) as the packet to dispatch, and a request's
 * reply channel; or why it can't be run (it is dropped).
 */
export function readEntry(
  codec: TextCodec,
  prefix: string,
  route: string,
  fields: Record<string, string>,
): { packet: EntryPacket; replyTo: string } | { drop: string } {
  const request = fields.k === 'req';
  let envelope: { pattern?: unknown; data?: unknown; credit?: unknown; headers?: unknown };

  try {
    envelope = codec.decode(fields.d ?? '') as typeof envelope;
  } catch {
    return { drop: `not ${codecLabel(codec)}` };
  }

  if (typeof envelope !== 'object' || envelope === null) return { drop: 'not a message' };

  if (request && !isReplyChannel(prefix, fields.r))
    return { drop: `its reply channel isn't under "${prefix}:r:"` };

  const pattern = envelope.pattern ?? route;
  // The trace context and request id a client added (see ReadPacket.headers).
  const headers =
    typeof envelope.headers === 'object' && envelope.headers !== null
      ? (envelope.headers as Record<string, string>)
      : undefined;
  const packet = request
    ? typeof envelope.credit === 'number'
      ? { pattern, data: envelope.data, id: fields.id, credit: envelope.credit, headers }
      : { pattern, data: envelope.data, id: fields.id, headers }
    : { pattern, data: envelope.data, headers };

  return { packet, replyTo: fields.r ?? '' };
}
