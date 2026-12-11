import type { Codec } from '../../interfaces/codec.interface';
import type { OutgoingEvent, OutgoingRequest } from '../../interfaces/transport.interface';
import { markEnvelope } from '../../wire/wire-marker';
import { toBuffer } from '../../wire/codec-io';

/**
 * A payload with per-message AMQP options: `headers`, `priority`, `persistent`,
 * `expiration`... Send it as `data` from a client, or return it from a handler to set the
 * reply's options.
 *
 *   client.send('report', new RmqRecordBuilder(input).setOptions({ priority: 3 }).build());
 */
export class RmqRecord<T = unknown> {
  constructor(
    readonly data: T,
    readonly options?: Record<string, unknown>,
  ) {}
}

/** Builds an RmqRecord. */
export class RmqRecordBuilder<T = unknown> {
  private options: Record<string, unknown> | undefined;

  constructor(private data?: T) {}

  setOptions(options: Record<string, unknown>): this {
    this.options = options;

    return this;
  }

  setData(data: T): this {
    this.data = data;

    return this;
  }

  build(): RmqRecord<T> {
    return new RmqRecord(this.data as T, this.options);
  }
}

/** A packet with an RmqRecord in `field` unwrapped: the record's data, and its options apart. */
export function unwrapRecord<P extends object>(
  packet: P,
  field: 'data' | 'response',
): { packet: P; options: Record<string, unknown> | undefined } {
  const value = (packet as Record<string, unknown>)[field];

  if (!(value instanceof RmqRecord)) return { packet, options: undefined };

  return { packet: { ...packet, [field]: value.data }, options: value.options };
}

/** A request or event as it is published: its body, and an RmqRecord's options. */
export interface Encoded {
  content: Buffer;
  options: Record<string, unknown> | undefined;
}

/**
 * The packet encoded as the message body, an RmqRecord's options apart; `marked`: with the
 * envelope marker (the native wire with JSON).
 */
export function encodeOutgoing(
  packet: OutgoingRequest | OutgoingEvent,
  codec: Codec,
  marked = false,
): Encoded {
  const { packet: body, options } = unwrapRecord(packet, 'data');

  return { content: toBuffer(codec.encode(marked ? markEnvelope(body) : body)), options };
}
