import type { NatsHeaders } from '../transports/nats/nats-connection';

/** The NATS transport's context: the subject and headers of a message. */
export class NatsContext {
  constructor(
    private readonly subject: string,
    /** The headers, or a function that reads them (parsed only when asked for). */
    private readonly headers: NatsHeaders | undefined | (() => NatsHeaders | undefined),
    private readonly pattern: string,
  ) {}

  /** The subject the message was published on (`time.us.east` for a `time.us.*` handler). */
  getSubject(): string {
    return this.subject;
  }

  /** The message's headers (nats.js' `MsgHdrs`: `get(key)`), or undefined when it has none. */
  getHeaders(): NatsHeaders | undefined {
    return typeof this.headers === 'function' ? this.headers() : this.headers;
  }

  /** The pattern of the handler it was routed to. */
  getPattern(): string {
    return this.pattern;
  }
}
