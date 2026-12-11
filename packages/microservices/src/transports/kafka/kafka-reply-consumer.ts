import { invalidKafkaClientTopic } from './kafka.constants';
import type {
  GroupAssignment,
  MessagesStream,
  PlatformaticConsumer,
  PlatformaticMessage,
} from './kafka-package';
import { lowestPartitions } from './kafka-reply-partitions';

export interface ReplyConsumerHooks {
  /** A reply record. */
  message(message: PlatformaticMessage): void;
  /** The new assignment, before requests are released: fail the ones whose partition moved. */
  assigned(assignments: GroupAssignment[]): void;
  /** The stream failed: fail what waits on it. */
  failed(error: unknown): void;
  warn(message: string): void;
}

/**
 * A client's reply consumer: the reply topics it reads, the lowest partition of each it is
 * assigned, and the rebalances in between. Requests wait (`ready()`) while a rebalance is in
 * progress, and until the partitions just assigned have a committed offset: one with none is
 * committed at its end first, so the client never reads the replies of others before it.
 */
export class KafkaReplyConsumer {
  readonly topics = new Set<string>();
  private stream: MessagesStream | undefined;
  private subscribed: Promise<void> = Promise.resolve();
  private lowest = new Map<string, number>();
  private settling: { done: Promise<void>; resolve: () => void } | undefined;
  private closed = false;
  /** Bumped by each rebalance and join: a seed of an older one doesn't release requests. */
  private epoch = 0;

  constructor(
    private readonly consumer: PlatformaticConsumer,
    private readonly hooks: ReplyConsumerHooks,
  ) {
    consumer.on('consumer:group:rebalance', () => {
      this.epoch++;
      this.unsettle();
    });
    consumer.on('consumer:group:leave', () => this.settle());
    consumer.on('consumer:group:join', (payload: { assignments?: GroupAssignment[] }) =>
      this.joined(payload.assignments ?? []),
    );
  }

  /** The reply partitions, for the group leader (`protocolsMetadata`). */
  get replyPartitions(): ReadonlyMap<string, number> {
    return this.lowest;
  }

  /** The lowest partition of `topic` this client is assigned, if any. */
  partitionOf(topic: string): number | undefined {
    return this.lowest.get(topic);
  }

  /** Read the reply topics again, with the ones added since; resolves after the join. */
  subscribe(): Promise<void> {
    this.subscribed = this.subscribed.catch(() => {}).then(() => this.consume());
    this.subscribed.catch(() => {});

    return this.subscribed;
  }

  /** Resolves once subscribed and no rebalance is in progress. */
  async ready(): Promise<void> {
    await this.subscribed;

    while (this.settling) await this.settling.done;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.settle();
    const stream = this.stream;

    this.stream = undefined;
    await stream?.close().catch(() => {});
  }

  private async consume(): Promise<void> {
    const previous = this.stream;

    this.stream = undefined;
    await previous?.close().catch(() => {});

    if (this.closed || this.topics.size === 0) return;

    const before = this.epoch;
    const stream = await this.consumer.consume({
      topics: [...this.topics],
      autocommit: true,
      mode: 'committed',
      fallbackMode: 'latest',
    });

    if (this.closed) return void (await stream.close().catch(() => {}));

    this.stream = stream;
    stream.on('data', (message) => this.hooks.message(message));
    stream.on('error', (error) => {
      if (this.stream !== stream) return;

      this.stream = undefined;
      this.hooks.failed(error);

      if (!this.closed) void this.subscribe();
    });

    // Already in the group with these topics: no join event comes.
    if (this.epoch === before) this.joined(this.consumer.assignments ?? []);

    while (this.settling) await this.settling.done;
  }

  private joined(assignments: GroupAssignment[]): void {
    const epoch = ++this.epoch;

    this.unsettle();
    this.lowest = lowestPartitions(assignments);
    this.hooks.assigned(assignments);
    void this.seed(assignments).finally(() => {
      if (epoch === this.epoch) this.settle();
    });
  }

  /**
   * Commits the end offset of each assigned reply partition that has no commit yet, so a
   * later rebalance resumes there rather than at the end (skipping a reply that landed
   * meanwhile) or at the start (reading every old reply).
   */
  private async seed(assignments: GroupAssignment[]): Promise<void> {
    const mine = assignments.filter((a) => this.topics.has(a.topic) && a.partitions.length > 0);

    if (mine.length === 0) return;

    try {
      const committed = await this.consumer.listCommittedOffsets({ topics: mine });
      const missing = mine.flatMap(({ topic, partitions }) =>
        partitions
          .filter((p) => (committed.get(topic)?.[p] ?? -1n) < 0n)
          .map((partition) => ({ topic, partition })),
      );

      if (missing.length === 0) return;

      const ends = await this.consumer.listOffsets({
        topics: [...new Set(missing.map((m) => m.topic))],
      });
      const offsets = missing.flatMap(({ topic, partition }) => {
        const offset = ends.get(topic)?.[partition];

        return offset === undefined ? [] : [{ topic, partition, offset, leaderEpoch: -1 }];
      });

      if (offsets.length > 0) await this.consumer.commit({ offsets });
    } catch (error) {
      this.hooks.warn(
        `KAFKA: could not record the reply partitions' starting offsets: ${(error as Error)?.message ?? error}`,
      );
    }
  }

  private unsettle(): void {
    if (this.settling) return;

    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));

    this.settling = { done, resolve };
  }

  private settle(): void {
    const settling = this.settling;

    this.settling = undefined;
    settling?.resolve();
  }
}

/** No partition of the reply topic is this client's. */
export class InvalidReplyTopicError extends Error {
  constructor(topic: string) {
    super(invalidKafkaClientTopic(topic));
    this.name = 'InvalidKafkaClientTopicException';
  }
}
