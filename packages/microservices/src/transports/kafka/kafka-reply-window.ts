import { describeError } from './kafka-dead-letter';
import { retryDelay, type Delivery } from './kafka-partitions';

/** A record taken, in offset order: committed once it and every record before it are done. */
interface Pending {
  readonly offset: bigint;
  readonly commit: (() => Promise<void>) | undefined;
  /** Its reply landed, was given up on (`ok` false), or it had none. */
  done: boolean;
  ok: boolean;
}

/** A partition's records, of one ownership of it, whose replies or commits are on their way. */
interface PartitionWindow {
  /** A record of this ownership: once it isn't owned, a record that is starts a new window. */
  readonly owner: Delivery;
  /** Taken and not yet released for commit, oldest first. */
  readonly pending: Pending[];
  /** Replies still on their way to the broker. */
  inFlight: number;
  /** The record waiting for room (records of a partition are taken one at a time). */
  waiting: (() => void) | undefined;
  /** A reply was given up on: nothing after it is committed, so it is delivered again. */
  broken: boolean;
  /** Resolves once nothing is pending. */
  idle: PromiseWithResolvers<void> | undefined;
}

export interface ReplyWindowOptions {
  /** Replies of one partition on their way at once; the next record waits past that. */
  size: number;
  /**
   * Records of one partition taken and not yet released for commit (held behind a reply on
   * its way) beyond which the next record waits. Default: 1024.
   */
  maxPending?: number;
  retryInitial: number;
  retryMax: number;
  /** Retries of a reply before it is given up on; undefined: no limit. */
  maxRetries: number | undefined;
  warn(message: string): void;
  error(message: string): void;
  /** False once the server is closing: replies still failing are given up on. */
  live(): boolean;
}

const DEFAULT_MAX_PENDING = 1024;

const keyOf = ({ message }: Delivery) => `${message.topic}\u0000${message.partition}`;
const where = ({ message }: Delivery) =>
  `topic "${message.topic}", partition ${message.partition}, offset ${message.offset}`;

/**
 * Replies of a partition's requests published without the next record waiting for the broker,
 * up to `size` at once. Commits keep to offset order: a record is committed once its reply
 * and every record before it are. They aren't waited for one by one: each record's commit is
 * handed on as soon as it may go, and the commit queue folds the ones that arrive while a
 * commit is in flight into the next. A reply that fails is published again after a backoff (the
 * handler doesn't run again); while it does, nothing after it is committed. Given up on (the
 * partition was lost, or the server is closing), it and the records after it stay
 * uncommitted, so they are delivered again; a record of a later ownership of the partition
 * starts afresh. Past `maxRetries` its failure is logged and it is committed: the reply is lost.
 */
export class ReplyWindow {
  private readonly partitions = new Map<string, PartitionWindow>();
  /** Every window with records pending, of current and earlier ownerships. */
  private readonly open = new Set<PartitionWindow>();
  private readonly commits = new Set<Promise<void>>();
  private readonly maxPending: number;
  /** close() was called: replies still failing are given up on, backoffs cut short. */
  private closed = false;
  private readonly sleeping = new Set<() => void>();

  constructor(private readonly options: ReplyWindowOptions) {
    this.maxPending = Math.max(1, options.maxPending ?? DEFAULT_MAX_PENDING);
  }

  /**
   * Takes a done record: `reply` publishes its reply (undefined: it has none to wait for),
   * `commit` commits it. Resolves once the record can return (there is room).
   */
  take(
    delivery: Delivery,
    reply: (() => Promise<unknown>) | undefined,
    commit: (() => Promise<void>) | undefined,
  ): Promise<void> {
    const key = keyOf(delivery);
    let window = this.partitions.get(key);

    // Lost and regained since: what became of the old ownership's replies is no concern here.
    if (!window || (!window.owner.owned() && delivery.owned())) {
      window = {
        owner: delivery,
        pending: [],
        inFlight: 0,
        waiting: undefined,
        broken: false,
        idle: undefined,
      };
      this.partitions.set(key, window);
    }

    const entry: Pending = { offset: delivery.message.offset, commit, done: !reply, ok: true };

    window.pending.push(entry);

    if (!window.idle) {
      window.idle = Promise.withResolvers<void>();
      this.open.add(window);
    }

    const w = window;

    if (reply) {
      w.inFlight++;
      void this.publish(delivery, reply)
        .catch(() => false)
        .then((ok) => {
          w.inFlight--;
          entry.done = true;
          entry.ok = ok;
          this.release(key, w);
        });
    } else this.release(key, w);

    if (!this.full(w)) return Promise.resolve();

    return new Promise<void>((resolve) => (w.waiting = resolve));
  }

  /**
   * Per partition (PartitionQueues keys), the oldest record of its current ownership not yet
   * committed: its reply, or one before it, is still on its way. Reading must start there again.
   */
  held(): Map<string, bigint> {
    const out = new Map<string, bigint>();

    for (const [key, w] of this.partitions) {
      const oldest = w.pending[0];

      if (oldest && w.owner.owned()) out.set(key, oldest.offset);
    }

    return out;
  }

  /**
   * The server is closing: a reply still failing is given up on (its record left uncommitted,
   * so delivered again), and a backoff in progress ends now rather than holding close().
   */
  close(): void {
    this.closed = true;

    for (const wake of this.sleeping) wake();

    this.sleeping.clear();
  }

  /** Settles once every record taken is committed or left (close() waits for it). */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.open].map((w) => w.idle!.promise));
    await Promise.allSettled(this.commits);
  }

  private full(w: PartitionWindow): boolean {
    return w.inFlight >= this.options.size || w.pending.length > this.maxPending;
  }

  /** Hands on the commits of the done records at the head, in order; wakes a record waiting. */
  private release(key: string, w: PartitionWindow): void {
    while (w.pending.length > 0 && w.pending[0]!.done) {
      const { ok, commit } = w.pending.shift()!;

      if (!ok) w.broken = true;

      if (w.broken || !commit) continue;

      const committing = commit()
        .catch(() => {})
        .finally(() => this.commits.delete(committing));

      this.commits.add(committing);
    }

    if (w.waiting && !this.full(w)) {
      const resolve = w.waiting;

      w.waiting = undefined;
      resolve();
    }

    if (w.pending.length > 0) return;

    // Nothing left on its way: a later record starts afresh.
    if (this.partitions.get(key) === w) this.partitions.delete(key);

    this.open.delete(w);
    const idle = w.idle;

    w.idle = undefined;
    idle?.resolve();
  }

  /** Publishes until it lands: true; false when given up on (the record is left uncommitted). */
  private async publish(delivery: Delivery, reply: () => Promise<unknown>): Promise<boolean> {
    const { retryInitial, retryMax, maxRetries, warn, error, live } = this.options;

    for (let attempt = 1; ; attempt++) {
      try {
        await reply();

        return true;
      } catch (failure) {
        if (!delivery.owned() || !live() || this.closed) return false;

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
        await this.backoff(wait);

        if (!delivery.owned() || !live() || this.closed) return false;
      }
    }
  }

  /** Waits `ms`, or until close(). */
  private backoff(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.sleeping.delete(wake);
        resolve();
      };

      const timer = setTimeout(wake, ms);

      this.sleeping.add(wake);
    });
  }
}
