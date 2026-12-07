/**
 * A payload with per-message AMQP options (Nest's `RmqRecord`): `headers`, `priority`,
 * `persistent`, `expiration`... Send it as `data` from a client, or return it from a handler
 * to set the reply's options.
 *
 *   client.send('report', new RmqRecordBuilder(input).setOptions({ priority: 3 }).build());
 */
export class RmqRecord<T = unknown> {
  constructor(
    readonly data: T,
    readonly options?: Record<string, unknown>,
  ) {}
}

/** Builds an RmqRecord (Nest's `RmqRecordBuilder`). */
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
