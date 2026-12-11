import { MailTransportError } from '../errors/mail-transport.error';
import type { Address } from '../interfaces/address.interface';
import type { PreparedMessage } from '../interfaces/prepared-message.interface';
import type {
  MailTransport,
  TransportContext,
  TransportResult,
} from '../interfaces/transport.interface';

/** A message the test transport accepted. */
export interface SentMail extends PreparedMessage {
  /** The id it was given (`test-1`, `test-2`...). */
  readonly id: string;
  readonly idempotencyKey: string;
  /** Whether it went through `sendBatch()`. */
  readonly batch: boolean;
}

export interface TestTransportOptions {
  /** Default `'test'`. */
  name?: string;
  /** Implement `sendBatch()`, so batches arrive as one call. Default true. */
  batch?: boolean;
  /**
   * Act as a provider with idempotency keys (like Resend), so failures with an unknown
   * outcome are retried. Default true; false behaves like Postmark.
   */
  idempotent?: boolean;
  /** How long keys are remembered, in ms, when `idempotent`. Default: forever. */
  idempotencyWindow?: number;
}

type Failure = MailTransportError | ((message: PreparedMessage) => MailTransportError | undefined);

/**
 * An in-memory outbox for tests: nothing leaves the process. Messages are recorded fully
 * rendered (html and text from React templates, attachment bytes), so assertions see what a
 * provider would receive.
 *
 *   const outbox = testTransport();
 *   MailModule.forRoot({ from: 'app@example.com', transport: outbox });
 *   expect(outbox.last?.subject).toBe('Welcome');
 */
export class TestTransport implements MailTransport {
  readonly name: string;
  readonly idempotent: boolean;
  readonly idempotencyWindow: number | undefined;
  /** Everything accepted, oldest first. */
  readonly sent: SentMail[] = [];
  /** Calls made, failed ones included: one per send() or sendBatch(). */
  calls = 0;
  private readonly failures: Failure[] = [];
  private seq = 0;
  private readonly batching: boolean;

  constructor(options: TestTransportOptions = {}) {
    this.name = options.name ?? 'test';
    this.batching = options.batch ?? true;
    this.idempotent = options.idempotent ?? true;
    this.idempotencyWindow = options.idempotencyWindow;

    if (!this.batching) this.sendBatch = undefined;
  }

  /** The most recent message, if any. */
  get last(): SentMail | undefined {
    return this.sent.at(-1);
  }

  /** Messages with this address in to, cc or bcc. */
  to(address: string): SentMail[] {
    const wanted = address.toLowerCase();
    const has = (list: readonly Address[]) => list.some((a) => a.address.toLowerCase() === wanted);

    return this.sent.filter((m) => has(m.to) || has(m.cc) || has(m.bcc));
  }

  /** Forget everything sent and any queued failures. */
  clear(): void {
    this.sent.length = 0;
    this.failures.length = 0;
    this.calls = 0;
  }

  /**
   * Make the next call fail with this error (queue several for several calls). A function
   * decides per message and returns undefined to let it through.
   */
  failNext(error: Failure = new MailTransportError(this.name, 'simulated failure')): this {
    this.failures.push(error);

    return this;
  }

  async send(message: PreparedMessage, ctx: TransportContext): Promise<TransportResult> {
    this.calls++;
    this.fail(message, ctx);

    return { id: this.record(message, ctx, false) };
  }

  sendBatch: MailTransport['sendBatch'] = async (messages, ctx) => {
    this.calls++;
    this.fail(messages[0]!, ctx);

    return messages.map((m) => ({ id: this.record(m, ctx, true) }));
  };

  private fail(message: PreparedMessage, ctx: TransportContext): void {
    ctx.signal.throwIfAborted();
    const next = this.failures[0];

    if (!next) return;

    const error = typeof next === 'function' ? next(message) : next;

    if (typeof next !== 'function' || error) this.failures.shift();

    if (error) throw error;
  }

  private record(message: PreparedMessage, ctx: TransportContext, batch: boolean): string {
    const id = `${this.name}-${++this.seq}`;

    this.sent.push({ ...message, id, idempotencyKey: ctx.idempotencyKey, batch });

    return id;
  }
}

/** An in-memory outbox for tests; see `TestTransport`. */
export function testTransport(options?: TestTransportOptions): TestTransport {
  return new TestTransport(options);
}
