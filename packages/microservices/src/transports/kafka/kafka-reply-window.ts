import { describeError } from './kafka-dead-letter';
import { retryDelay, type Delivery } from './kafka-partitions';

/** A partition's records whose replies or commits are on their way. */
interface PartitionWindow {
  /** Settles once every record taken so far is committed (or left uncommitted). */
  tail: Promise<void>;
  /** Replies still on their way to the broker. */
  inFlight: number;
  /** Records waiting for a reply to land before they return. */
  waiting: Array<() => void>;
  /** A reply was given up on: nothing after it is committed, so it is delivered again. */
  broken: boolean;
}

export interface ReplyWindowOptions {
  /** Replies of one partition on their way at once; the next record waits past that. */
  size: number;
  retryInitial: number;
  retryMax: number;
  /** Retries of a reply before it is given up on; undefined: no limit. */
  maxRetries: number | undefined;
  warn(message: string): void;
  error(message: string): void;
  /** False once the server is closing: replies still failing are given up on. */
  live(): boolean;
}

const keyOf = ({ message }: Delivery) => `${message.topic}\u0000${message.partition}`;
const where = ({ message }: Delivery) =>
  `topic "${message.topic}", partition ${message.partition}, offset ${message.offset}`;

/**
 * Replies of a partition's requests published without the next record waiting for the broker,
 * up to `size` at once. Commits keep to offset order: a record is committed once its reply
 * and every record before it are. A reply that fails is published again after a backoff (the
 * handler doesn't run again); while it does, nothing after it is committed. Given up on (the
 * partition was lost, or the server is closing), it and the records after it stay
 * uncommitted, so they are delivered again. Past `maxRetries` its failure is logged and it is
 * committed: the reply is lost.
 */
export class ReplyWindow {
  private readonly partitions = new Map<string, PartitionWindow>();

  constructor(private readonly options: ReplyWindowOptions) {}

  /**
   * Takes a done record: `reply` publishes its reply (undefined: it has none to wait for),
   * `commit` commits it. Resolves once the record can return (a slot is free).
   */
  take(
    delivery: Delivery,
    reply: (() => Promise<unknown>) | undefined,
    commit: (() => Promise<void>) | undefined,
  ): Promise<void> {
    const key = keyOf(delivery);
    let state = this.partitions.get(key);
    if (!state) {
      state = { tail: Promise.resolve(), inFlight: 0, waiting: [], broken: false };
      this.partitions.set(key, state);
    }
    const window = state;
    let landed: Promise<boolean> = Promise.resolve(true);
    if (reply) {
      window.inFlight++;
      landed = this.publish(delivery, reply).finally(() => {
        window.inFlight--;
        window.waiting.shift()?.();
      });
    }
    const tail = window.tail
      .then(() => landed)
      .then(async (ok) => {
        if (!ok) window.broken = true;
        if (window.broken || !commit) return;
        await commit();
      });
    window.tail = tail;
    void tail.then(() => {
      // Nothing left on its way: a later record starts afresh.
      if (window.tail === tail && window.inFlight === 0) this.partitions.delete(key);
    });
    if (window.inFlight < this.options.size) return Promise.resolve();
    return new Promise<void>((resolve) => window.waiting.push(resolve));
  }

  /** Settles once every record taken is committed or left (close() waits for it). */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.partitions.values()].map((w) => w.tail));
  }

  /** Publishes until it lands: true; false when given up on (the record is left uncommitted). */
  private async publish(delivery: Delivery, reply: () => Promise<unknown>): Promise<boolean> {
    const { retryInitial, retryMax, maxRetries, warn, error, live } = this.options;
    for (let attempt = 1; ; attempt++) {
      try {
        await reply();
        return true;
      } catch (failure) {
        if (!delivery.owned() || !live()) return false;
        if (maxRetries !== undefined && attempt > maxRetries) {
          error(
            `KAFKA: gave up publishing a reply after ${attempt} attempts (${where(delivery)}): ${describeError(failure)}`,
          );
          return true;
        }
        const wait = retryDelay(attempt, retryInitial, retryMax);
        warn(
          `KAFKA: a reply could not be published (${where(delivery)}, attempt ${attempt}), publishing it again in ${wait}ms: ${describeError(failure)}`,
        );
        await Bun.sleep(wait);
        if (!delivery.owned() || !live()) return false;
      }
    }
  }
}
