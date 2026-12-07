/**
 * A NATS payload with headers (Nest's `NatsRecord`). Send one as the data of `send()` or
 * `emit()`, or return one from a handler: its `data` goes in the packet and its `headers`
 * on the NATS message. Headers are a plain object, or nats.js' `MsgHdrs`.
 */
export class NatsRecord<TData = unknown, THeaders = Record<string, string>> {
  constructor(
    readonly data: TData,
    readonly headers?: THeaders,
  ) {}
}

/**
 * Builds a NatsRecord (Nest's `NatsRecordBuilder`):
 *
 *   new NatsRecordBuilder(order).setHeaders({ 'x-version': '2' }).build()
 */
export class NatsRecordBuilder<TData = unknown, THeaders = Record<string, string>> {
  private headers: THeaders | undefined;

  constructor(private data?: TData) {}

  setHeaders(headers: THeaders): this {
    this.headers = headers;
    return this;
  }

  setData(data: TData): this {
    this.data = data;
    return this;
  }

  build(): NatsRecord<TData, THeaders> {
    return new NatsRecord(this.data as TData, this.headers);
  }
}
