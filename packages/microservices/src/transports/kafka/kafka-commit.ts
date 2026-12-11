import type { Delivery } from './kafka-partitions';

/** ms close() waits for commits on their way. */
const COMMIT_FLUSH_TIMEOUT = 5000;

/** Waits for `commits` to settle, for COMMIT_FLUSH_TIMEOUT ms at most. */
export async function flushCommits(commits: ReadonlySet<Promise<unknown>>): Promise<void> {
  if (commits.size === 0) return;

  let timer: ReturnType<typeof setTimeout> | undefined;

  await Promise.race([
    Promise.allSettled(commits),
    new Promise((resolve) => (timer = setTimeout(resolve, COMMIT_FLUSH_TIMEOUT))),
  ]);
  clearTimeout(timer);
}

/** ms between asks to flush a commit that hasn't settled. */
const COMMIT_NUDGE_INTERVAL = 500;

/**
 * Commits a record's offset through its stream. Settles once it is committed, has failed
 * (`warn` is called), or no longer should be (`live()` false: the partition was lost or the
 * server is closing, so the record is left uncommitted and delivered again).
 *
 * platformatic queues a commit made while the consumer rejoins its group and flushes it on the
 * next commit: with nothing else committing, it would wait forever. So it's asked again.
 */
export function commitRecord(
  delivery: Delivery,
  live: () => boolean,
  warn: (message: string) => void,
): Promise<void> {
  const { message } = delivery;

  return new Promise<void>((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) return;

      settled = true;
      clearInterval(nudge);
      resolve();
    };

    const attempt = () => {
      if (settled) return;

      if (!delivery.owned() || !live()) return finish();

      Promise.resolve()
        .then(() => message.commit())
        .then(finish, (error: unknown) => {
          if (settled) return;

          warn(
            `KAFKA: could not commit offset ${message.offset} of ${message.topic}[${message.partition}]: ${(error as Error)?.message ?? error}`,
          );
          finish();
        });
    };

    const nudge = setInterval(attempt, COMMIT_NUDGE_INTERVAL);

    attempt();
  });
}

/**
 * Whether `delivery` should be committed rather than `next`: owned beats lost (a record of an
 * ownership since lost isn't committed, and would hold back one read again since), then the
 * higher offset.
 */
const supersedes = (delivery: Delivery, next: Delivery): boolean => {
  const owned = delivery.owned();

  if (owned !== next.owned()) return owned;

  return next.message.offset < delivery.message.offset;
};

/** A partition's commits: one in flight, and the latest record waiting behind it. */
interface PartitionCommits {
  running: boolean;
  next: Delivery | undefined;
  waiting: Array<() => void>;
}

/**
 * Commits records' offsets one partition at a time: one commit in flight per partition, and
 * the records done meanwhile committed together by the latest one (a commit covers every
 * offset before it). Their promises settle when a commit covering them has.
 */
export class CommitQueue {
  private readonly partitions = new Map<string, PartitionCommits>();

  constructor(private readonly run: (delivery: Delivery) => Promise<void>) {}

  commit(delivery: Delivery): Promise<void> {
    const { topic, partition } = delivery.message;
    const key = `${topic}\u0000${partition}`;
    let state = this.partitions.get(key);

    if (!state) {
      state = { running: false, next: undefined, waiting: [] };
      this.partitions.set(key, state);
    }

    const queued = state;

    if (!queued.next || supersedes(delivery, queued.next)) queued.next = delivery;

    const settled = new Promise<void>((resolve) => queued.waiting.push(resolve));

    if (!queued.running) this.drain(key, queued);

    return settled;
  }

  private drain(key: string, state: PartitionCommits): void {
    const delivery = state.next;

    if (!delivery) {
      state.running = false;

      if (state.waiting.length === 0) this.partitions.delete(key);

      return;
    }

    const waiting = state.waiting;

    state.next = undefined;
    state.waiting = [];
    state.running = true;
    void this.run(delivery).then(() => {
      for (const resolve of waiting) resolve();

      this.drain(key, state);
    });
  }
}
