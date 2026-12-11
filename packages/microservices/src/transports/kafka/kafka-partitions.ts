import type { PlatformaticMessage } from './kafka-package';

/** How handling a record ended: done with it (committed or skipped), or run it again later. */
export type RecordOutcome = 'done' | 'retry';

/** A record being handled. */
export interface Delivery {
  readonly message: PlatformaticMessage;
  /** 1 for the first run, 2 for the first retry... */
  readonly attempt: number;
  /** False once the partition was revoked: don't commit it (its new owner reads it). */
  owned(): boolean;
}

export interface PartitionQueuesOptions {
  /** Records held (queued and in flight) beyond which the source is paused. */
  maxBuffered: number;
  /** Partitions handled at once. */
  concurrency: number;
  /** Waits before running a failed record again: first, longest (doubling in between). */
  retryInitial: number;
  retryMax: number;
  handle(delivery: Delivery): Promise<RecordOutcome>;
  pause(): void;
  resume(): void;
  /** Records fetched by the source but not emitted yet. */
  sourceBuffered(): number;
  /** Read again from the committed offsets (a partition dropped records past its cap). */
  refetch(): void;
}

interface Partition {
  readonly key: string;
  readonly queue: PlatformaticMessage[];
  /** Highest offset taken in: a record fetched again isn't run twice. */
  seen: bigint;
  running: boolean;
  /** The head failed and waits out its backoff: the partition holds no concurrency slot. */
  backoff: ReturnType<typeof setTimeout> | undefined;
  attempt: number;
  /** Bumped when the partition is revoked: deliveries of an older epoch aren't committed. */
  epoch: number;
  /** Records past the cap were dropped: take nothing until the source reads again. */
  dropping: boolean;
}

const keyOf = (topic: string, partition: number) => `${topic}\u0000${partition}`;

/** The wait before the run after `attempt` failed ones. */
export const retryDelay = (attempt: number, initial: number, max: number): number =>
  Math.min(max, initial * 2 ** Math.max(0, attempt - 1));

/**
 * Per-partition ordering with bounded memory. The records of one partition run one at a
 * time, in offset order. Partitions run concurrently, up to `concurrency`. Once
 * `maxBuffered` records are held by partitions that can make progress, the source is paused
 * until half of them are done.
 *
 * A failed record (`'retry'`) stays at the head of its partition and runs again after a
 * backoff. Meanwhile the partition gives up its concurrency slot and its queue doesn't count
 * toward the pause, so other partitions go on. Its queue is capped at `maxBuffered`: past that,
 * its records are dropped and read again (`refetch`) once it has caught up.
 *
 * Only records of assigned partitions are taken. Records the source had already fetched when
 * a rebalance happened are taken only for partitions this member kept across it.
 */
export class PartitionQueues {
  private readonly partitions = new Map<string, Partition>();
  private readonly ready: Partition[] = [];
  private active = 0;
  private paused = false;
  private stopped = false;
  private assigned: Set<string> | undefined;
  /** Records the source fetched before the last rebalance, still to come. */
  private stale = 0;
  /** Partitions owned without a break since those records were fetched. */
  private staleOwned = new Set<string>();
  private refetching = false;

  constructor(private readonly options: PartitionQueuesOptions) {}

  static key = keyOf;

  /** Records held: queued plus in flight. */
  get size(): number {
    let size = 0;

    for (const p of this.partitions.values()) size += p.queue.length;

    return size;
  }

  push(message: PlatformaticMessage): void {
    if (this.stopped) return;

    const key = keyOf(message.topic, message.partition);

    if (this.stale > 0) {
      this.stale--;

      if (!this.staleOwned.has(key)) return;
    }

    if (this.assigned && !this.assigned.has(key)) return;

    let p = this.partitions.get(key);

    if (!p) {
      p = {
        key,
        queue: [],
        seen: -1n,
        running: false,
        backoff: undefined,
        attempt: 1,
        epoch: 0,
        dropping: false,
      };
      this.partitions.set(key, p);
    }

    if (message.offset <= p.seen || p.dropping) return;

    if (p.backoff && p.queue.length >= this.options.maxBuffered) {
      // A stuck partition can't grow without bound: drop, and read these again later.
      p.dropping = true;

      return;
    }

    p.seen = message.offset;
    p.queue.push(message);
    this.balance();
    this.schedule(p);
  }

  /**
   * After a rebalance: `assigned` is now this member's. Partitions not in it are forgotten:
   * their queued records are dropped (the new owner reads them from the last commit) and a
   * record in flight finishes but isn't committed.
   */
  retain(assigned: Set<string>): void {
    const kept = new Set([...assigned].filter((k) => !this.assigned || this.assigned.has(k)));

    this.staleOwned =
      this.stale > 0 ? new Set([...kept].filter((k) => this.staleOwned.has(k))) : kept;
    this.stale = this.options.sourceBuffered();
    this.assigned = assigned;

    for (const p of this.partitions.values()) if (!assigned.has(p.key)) this.revoke(p);

    this.balance();
  }

  /**
   * Where reading must start again for each assigned partition this member has taken records
   * of: its oldest record not done yet, else the one after the last it took.
   */
  positions(): Map<string, bigint> {
    const out = new Map<string, bigint>();

    for (const p of this.partitions.values()) {
      if (this.assigned && !this.assigned.has(p.key)) continue;

      const head = p.queue[0];

      if (head) out.set(p.key, head.offset);
      else if (p.seen >= 0n) out.set(p.key, p.seen + 1n);
    }

    return out;
  }

  /** A new source starts reading from the committed offsets: records it repeats are skipped. */
  restarted(): void {
    this.refetching = false;
    this.stale = 0;

    // A partition that dropped records takes them again: `seen` is still the last one it took.
    for (const p of this.partitions.values()) p.dropping = false;
  }

  /**
   * Take nothing more and start nothing more: queued records are dropped (uncommitted, so
   * delivered again later), records in flight finish and still commit, and a record waiting
   * out a backoff is given up (uncommitted).
   */
  stop(): void {
    this.stopped = true;

    for (const p of this.partitions.values()) {
      if (p.backoff) {
        clearTimeout(p.backoff);
        p.backoff = undefined;
      }

      p.queue.splice(p.running ? 1 : 0);
    }

    this.ready.length = 0;
  }

  private revoke(p: Partition): void {
    p.epoch++;
    p.seen = -1n;
    p.dropping = false;
    p.attempt = 1;

    if (p.backoff) {
      clearTimeout(p.backoff);
      p.backoff = undefined;
    }

    // The head stays while it runs (it is released when it ends); the rest goes now.
    p.queue.splice(p.running ? 1 : 0);

    if (!p.running) this.partitions.delete(p.key);
  }

  /** Pause or resume the source by the records of partitions that can make progress. */
  private balance(): void {
    if (this.stopped) return;

    let load = 0;

    for (const p of this.partitions.values()) if (!p.backoff) load += p.queue.length;

    if (!this.paused && load >= this.options.maxBuffered) {
      this.paused = true;
      this.options.pause();
    } else if (this.paused && load <= this.options.maxBuffered / 2) {
      this.paused = false;
      this.options.resume();
    }
  }

  private schedule(p: Partition): void {
    if (p.running || p.backoff || p.queue.length === 0 || this.ready.includes(p)) return;

    this.ready.push(p);
    this.drainReady();
  }

  private drainReady(): void {
    while (!this.stopped && this.active < this.options.concurrency && this.ready.length > 0) {
      const p = this.ready.shift()!;

      if (p.running || p.backoff || p.queue.length === 0) continue;

      this.run(p);
    }
  }

  private run(p: Partition): void {
    const message = p.queue[0]!;
    const epoch = p.epoch;

    p.running = true;
    this.active++;
    const delivery: Delivery = { message, attempt: p.attempt, owned: () => p.epoch === epoch };
    let outcome: RecordOutcome = 'done';

    this.options
      .handle(delivery)
      .then(
        (o) => void (outcome = o),
        () => void (outcome = 'retry'),
      )
      .finally(() => {
        this.active--;
        p.running = false;

        if (outcome === 'retry' && delivery.owned() && !this.stopped) {
          const wait = retryDelay(p.attempt, this.options.retryInitial, this.options.retryMax);

          p.attempt++;
          p.backoff = setTimeout(() => {
            p.backoff = undefined;
            this.balance();
            this.schedule(p);
          }, wait);
        } else this.finished(p);

        this.balance();
        this.drainReady();
      });
  }

  /** The head of `p` is done: committed, skipped, or (revoked meanwhile) left to the new owner. */
  private finished(p: Partition): void {
    p.queue.shift();
    p.attempt = 1;

    if (this.partitions.get(p.key) !== p) return;

    if (p.queue.length === 0 && p.seen === -1n) {
      // Revoked while it ran, and nothing taken in since.
      this.partitions.delete(p.key);

      return;
    }

    if (p.dropping && p.queue.length === 0 && !this.refetching && !this.stopped) {
      this.refetching = true;
      this.options.refetch();
    }

    this.schedule(p);
  }
}
