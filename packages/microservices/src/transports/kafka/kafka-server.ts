import { RpcConnectionError } from '../../exceptions/client.errors';
import type { KafkaTransportOptions } from '../../interfaces/kafka-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { MessageDispatcher, ServerTransport } from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import {
  KAFKA_DEFAULT_MAX_BUFFERED,
  KAFKA_DEFAULT_REPLIES_IN_FLIGHT,
  KAFKA_RETRY_INITIAL,
  KAFKA_RETRY_MAX,
  KAFKA_SERVER_POSTFIX,
} from './kafka.constants';
import {
  clientIdOf,
  consumerOptions,
  groupIdOf,
  producerOptions,
  warnUnsupported,
} from './kafka-config';
import {
  loadKafka,
  type GroupAssignment,
  type MessagesStream,
  type PlatformaticConsumer,
  type PlatformaticProducer,
} from './kafka-package';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { KafkaControlReader } from './kafka-control';
import { KafkaParser } from './kafka-parser';
import { CommitQueue, commitRecord, flushCommits } from './kafka-commit';
import { PartitionQueues, type Delivery } from './kafka-partitions';
import { pinPositions, trackStarts } from './kafka-positions';
import { KafkaRecordHandler } from './kafka-record-handler';
import { ReplyWindow } from './kafka-reply-window';
import { abortable, explainGroupError, waitForBroker } from './kafka-startup';

/** ms before a consumer stream that failed is opened again. */
const RESTREAM_DELAY = 1000;

/** Group timings (shorter than platformatic's defaults, so a dead member is noticed sooner). */
const GROUP_DEFAULTS = {
  sessionTimeout: 30_000,
  rebalanceTimeout: 60_000,
  heartbeatInterval: 3000,
};

/**
 * The Kafka transport's server, on @platformatic/kafka: one consumer in the group
 * `<groupId><postfixId>` subscribed to every handler's pattern as a topic, one producer for
 * replies.
 *
 * Records are handled in order within a partition and concurrently across partitions
 * (PartitionQueues), and each one's offset is committed once its handlers (and replies) are
 * done; see KafkaRecordHandler for what is committed and what runs again. Draining pauses
 * fetching and starts nothing new; records in flight finish and commit, and close() waits for
 * those commits before it leaves the group.
 */
export class KafkaServerTransport implements ServerTransport {
  readonly name = 'KAFKA';
  private consumer: PlatformaticConsumer | undefined;
  private producer: PlatformaticProducer | undefined;
  private stream: MessagesStream | undefined;
  private queues: PartitionQueues | undefined;
  private routes: readonly string[] = [];
  private stopped = false;
  private startup: AbortController | undefined;
  /** A stream being opened (again): close() waits for it before closing the consumer. */
  private opening: Promise<void> | undefined;
  private reopenTimer: ReturnType<typeof setTimeout> | undefined;
  /** A reopen is on its way: another trigger meanwhile (a refetch, a stream error) waits for it. */
  private reopening = false;
  /** Aborted by stopAccepting(): a reopen waiting on a broker that is down gives up. */
  private reopenAbort: AbortController | undefined;
  /** Where the current stream started reading each partition it was assigned. */
  private starts = new Map<string, bigint>();
  private readonly commits = new Set<Promise<void>>();
  /** Replies published without their partition waiting, and the commits behind them. */
  private window: ReplyWindow | undefined;
  /** One commit in flight per partition; the records done meanwhile go in the next. */
  private readonly commitQueue = new CommitQueue((delivery) =>
    commitRecord(
      delivery,
      () => !!this.consumer,
      (m) => this.logger.warn(m),
    ),
  );

  /** The wire it speaks. */
  /** Native wire: its reader of the control topic. */
  private control: KafkaControlReader | undefined;
  readonly wire: ResolvedWire;

  constructor(
    private readonly options: KafkaTransportOptions,
    private readonly logger: ServerLogger,
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'KAFKA');
  }

  /** Whether the consumer and producer are connected to a broker now. */
  get connected(): boolean {
    return !!this.consumer?.isConnected() && !!this.producer?.isConnected();
  }

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    this.stopped = false;
    this.routes = routes;
    const o = this.options;
    warnUnsupported(o, (m) => this.logger.warn(m));
    const kafka = await loadKafka();
    const { Consumer, Producer } = kafka;
    const clientId = clientIdOf(o, KAFKA_SERVER_POSTFIX);
    const groupId = groupIdOf(o, KAFKA_SERVER_POSTFIX);
    const consumer = (this.consumer = new Consumer({
      ...GROUP_DEFAULTS,
      ...consumerOptions(o, clientId, groupId, true),
    }));
    const producer = (this.producer = new Producer(producerOptions(o, clientId, true)));
    const retryInitial = o.client?.retry?.initialRetryTime ?? KAFKA_RETRY_INITIAL;
    const retryMax = o.client?.retry?.maxRetryTime ?? KAFKA_RETRY_MAX;
    const repliesInFlight = Math.max(1, o.run?.repliesInFlight ?? KAFKA_DEFAULT_REPLIES_IN_FLIGHT);
    const queues = (this.queues = new PartitionQueues({
      maxBuffered: Math.max(1, o.maxBufferedMessages ?? KAFKA_DEFAULT_MAX_BUFFERED),
      concurrency: Math.max(1, o.run?.partitionsConsumedConcurrently ?? Number.POSITIVE_INFINITY),
      retryInitial,
      retryMax,
      handle: (delivery) => records.handle(delivery),
      pause: () => this.stream?.pause(),
      resume: () => {
        if (!this.stopped) this.stream?.resume();
      },
      sourceBuffered: () => this.stream?.readableLength ?? 0,
      refetch: () => this.restream(),
    }));
    const records = new KafkaRecordHandler({
      dispatcher,
      parser: new KafkaParser(o.parser, this.wire),
      logger: this.logger,
      routes: new Set(routes),
      autoCommit: o.run?.autoCommit ?? true,
      retryInitial,
      retryMax,
      maxRetries: o.run?.maxRetries,
      deadLetterTopic: o.run?.deadLetterTopic,
      consumer: () => consumer,
      producer: () => this.producer,
      commit: (delivery) => this.commit(delivery),
      window: (this.window = new ReplyWindow({
        size: repliesInFlight,
        retryInitial,
        retryMax,
        maxRetries: o.run?.maxRetries,
        warn: (m) => this.logger.warn(m),
        error: (m) => this.logger.error(m),
        live: () => !!this.producer,
      })),
      repliesInFlight,
      controlPeer: () => control?.peer,
    });
    const control = (this.control = KafkaControlReader.of(o, this.wire, this.logger));
    consumer.on('consumer:group:join', (payload: { assignments?: GroupAssignment[] }) =>
      queues.retain(assignedKeys(payload.assignments ?? consumer.assignments ?? [])),
    );
    consumer.on('consumer:group:autocommit:error', (payload: { error: Error }) =>
      this.logger.warn(`KAFKA: commit failed: ${payload.error.message}`),
    );
    const startup = (this.startup = new AbortController());
    try {
      await waitForBroker(() => producer.metadata({ topics: [], forceUpdate: true, retries: 0 }), {
        signal: startup.signal,
        timeout: o.startupTimeout,
        retryInitial,
        retryMax,
        warn: (m) => this.logger.warn(m),
      });
      await control?.open(kafka, o, clientId, groupId, dispatcher);
      if (routes.length > 0) await abortable(this.openStream(), startup.signal);
    } catch (error) {
      await this.close();
      throw explainGroupError(error, groupId);
    } finally {
      if (this.startup === startup) this.startup = undefined;
    }
  }

  /** Opens the consumer stream, tracked so close() can wait for it. */
  private openStream(): Promise<void> {
    const opening = this.consume();
    this.opening = opening;
    void opening
      .catch(() => {})
      .finally(() => {
        if (this.opening === opening) this.opening = undefined;
      });
    return opening;
  }

  private async consume(): Promise<void> {
    const o = this.options;
    const stream = await this.consumer!.consume({
      topics: [...this.routes],
      autocommit: false,
      mode: 'committed',
      fallbackMode: o.subscribe?.fromBeginning ? 'earliest' : 'latest',
      highWaterMark: Math.max(
        1,
        Math.min(o.maxBufferedMessages ?? KAFKA_DEFAULT_MAX_BUFFERED, 1024),
      ),
    });
    // Listened to at once: a stream that fails while closing must not throw uncaught.
    stream.on('error', (error) => {
      if (this.stopped || this.stream !== stream) return;
      this.logger.error('KAFKA: the consumer stream failed; consuming again', error);
      this.restream();
    });
    if (this.stopped) return void (await stream.close().catch(() => {}));
    this.stream = stream;
    this.starts = trackStarts(stream);
    this.reopening = false;
    this.queues!.restarted();
    stream.on('data', (message) => {
      if (this.stream === stream) this.queues!.push(message);
    });
  }

  /**
   * Close the stream and open another, reading from the committed offsets. A partition with
   * none yet gets one first, where this member has to go on (see pinPositions()).
   */
  private restream(): void {
    if (this.reopening || this.stopped) return;
    this.reopening = true;
    const old = this.stream;
    const started = this.starts;
    this.stream = undefined;
    const failed = !old || old.destroyed;
    const abort = (this.reopenAbort = new AbortController());
    const reopening = (async () => {
      try {
        if (old) await abortable(old.close(), abort.signal).catch(() => {});
        if (this.stopped || !this.consumer) return;
        await abortable(
          pinPositions(this.consumer, this.queues!.positions(), old ? started : undefined),
          abort.signal,
        );
      } catch (error) {
        if (!this.stopped)
          this.logger.warn(
            `KAFKA: could not save the positions to consume again from: ${(error as Error)?.message ?? error}`,
          );
      }
    })();
    this.opening = reopening;
    void reopening.then(() => {
      if (this.opening === reopening) this.opening = undefined;
      if (this.stopped) return;
      this.reopenTimer = setTimeout(() => this.reopen(), failed ? RESTREAM_DELAY : 0);
    });
  }

  private reopen(): void {
    this.reopenTimer = undefined;
    if (this.stopped) return;
    this.openStream().catch((error: unknown) => {
      if (this.stopped) return;
      this.logger.error('KAFKA: could not consume again; retrying', error);
      this.reopenTimer = setTimeout(() => this.reopen(), RESTREAM_DELAY);
    });
  }

  /** Commits a record's offset, unless its partition has moved to another member. */
  private commit(delivery: Delivery): Promise<void> {
    // Lost partition, or closed (after drainTimeout): left uncommitted, so delivered again.
    if (!delivery.owned() || !this.consumer) return Promise.resolve();
    const done = this.commitQueue.commit(delivery).finally(() => this.commits.delete(done));
    this.commits.add(done);
    return done;
  }

  /** Stop fetching and start nothing new; records in flight finish (and commit). */
  async stopAccepting(): Promise<void> {
    this.stopped = true;
    this.startup?.abort(new RpcConnectionError('The Kafka server closed before it connected'));
    this.reopenAbort?.abort(new RpcConnectionError('The Kafka server closed'));
    this.stream?.pause();
    this.queues?.stop();
  }

  /** Waits for commits on their way, then closes the stream, leaves the group, closes the producer. */
  async close(): Promise<void> {
    await this.stopAccepting();
    clearTimeout(this.reopenTimer);
    // A stream still opening is closed by consume() once it sees `stopped`.
    await this.opening?.catch(() => {});
    // Replies on their way land (or are given up on) first: their commits follow them.
    await flushCommits(new Set([this.window?.settled()].filter((p) => p !== undefined)));
    await flushCommits(this.commits);
    await this.control?.close();
    const { stream, consumer, producer } = this;
    this.stream = undefined;
    this.consumer = undefined;
    this.producer = undefined;
    await stream?.close().catch((e: unknown) => this.logger.error('KAFKA: stream close failed', e));
    await consumer
      ?.close(true)
      .catch((e: unknown) => this.logger.error('KAFKA: consumer close failed', e));
    await producer
      ?.close(true)
      .catch((e: unknown) => this.logger.error('KAFKA: producer close failed', e));
  }
}

function assignedKeys(assignments: GroupAssignment[]): Set<string> {
  const keys = new Set<string>();
  for (const { topic, partitions } of assignments)
    for (const partition of partitions) keys.add(PartitionQueues.key(topic, partition));
  return keys;
}
