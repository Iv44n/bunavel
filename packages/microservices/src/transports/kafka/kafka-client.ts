import { RpcConnectionError } from '../../exceptions/client.errors';
import { connectionError, withContextHeaders } from './kafka-client-helpers';
import type { KafkaTransportOptions } from '../../interfaces/kafka-options.interface';
import type { ControlPacket } from '../../interfaces/packet.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import { patternToRoute } from '../../utils/transform-pattern';
import {
  invalidKafkaClientTopic,
  KAFKA_CLIENT_POSTFIX,
  KAFKA_REPLY_SUFFIX,
  KafkaHeaders,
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
  type PlatformaticConsumer,
  type PlatformaticMessage,
  type PlatformaticProducer,
} from './kafka-package';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { controlRecord, controlTopicOf } from './kafka-control';
import { CREDIT_HEADER, markOf } from './kafka-marker';
import { KafkaParser, rawHeaders } from './kafka-parser';
import { KafkaReplyConsumer } from './kafka-reply-consumer';
import {
  encodeReplyPartitions,
  isAssigned,
  replyPartitionAssigner,
} from './kafka-reply-partitions';
import { deserializeReply, serializeRecord, toProduced } from './kafka-serializer';
import { InvalidReplyTopicError } from './kafka-reply-consumer';
import { explainGroupError } from './kafka-startup';

interface Pending {
  handler: ReplyHandler;
  replyTopic: string;
  replyPartition: number;
}

const warn = (message: string) => console.warn(`[bunavel] ${message}`);

/**
 * The Kafka transport's client, on @platformatic/kafka. A request is published to the topic
 * named by its pattern with `kafka_correlationId`, `kafka_replyTopic` (`<pattern>.reply`) and
 * `kafka_replyPartition` (the lowest partition of the reply topic this client is assigned in
 * its group, `<groupId><postfixId>`), and its replies are read from there. A rebalance keeps
 * each member's reply partition; when one is taken away anyway, the requests waiting on it
 * fail.
 *
 * Reply topics are subscribed to on connect (`subscribeToResponseOf`), or on the first
 * `send()` to a pattern not subscribed yet, which then waits for the group to rebalance.
 */
export class KafkaClientTransport implements ClientTransport {
  private producer: PlatformaticProducer | undefined;
  private consumer: PlatformaticConsumer | undefined;
  private replies: KafkaReplyConsumer | undefined;
  private opening: Promise<void> | undefined;
  private ready = false;
  private generation = 0;
  private readonly replyTopics = new Set<string>();
  private readonly routes = new Map<string, Pending>();
  private readonly parser: KafkaParser;

  /** The wire it speaks. */
  readonly wire: ResolvedWire;
  /**
   * Native wire with its control topic: ControlPackets (stream pacing and cancel) go there.
   * Left out otherwise, so a request given up doesn't wait for a server that can't be told.
   */
  readonly control?: (packet: ControlPacket, to: { address?: string }) => void;

  constructor(
    private readonly options: KafkaTransportOptions = {},
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'KAFKA');
    this.parser = new KafkaParser(options.parser, this.wire);
    const controlTopic = controlTopicOf(options, this.wire);

    if (controlTopic) this.control = (packet, to) => this.sendControl(controlTopic, packet, to);

    warnUnsupported(options, warn);

    for (const pattern of options.subscribeToResponseOf ?? []) this.subscribeToResponseOf(pattern);
  }

  get connected(): boolean {
    return this.ready && !!this.producer?.isConnected();
  }

  /** Subscribe to the reply topic of `pattern` when connecting. */
  subscribeToResponseOf(pattern: string | Record<string, unknown>): void {
    const topic = patternToRoute(pattern) + KAFKA_REPLY_SUFFIX;

    if (this.options.producerOnlyMode || this.replyTopics.has(topic)) return;

    this.replyTopics.add(topic);

    if (this.ready && this.replies) {
      this.replies.topics.add(topic);
      void this.replies.subscribe();
    }
  }

  /** Connect, or check the broker is reachable: rejects with RpcConnectionError if not. */
  connect(): Promise<void> {
    if (this.ready) {
      return this.producer!.metadata({ topics: [], forceUpdate: true, retries: 0 }).then(
        () => this.replies?.ready(),
        (error: unknown) => Promise.reject(connectionError('Kafka is unreachable', error)),
      );
    }

    return (this.opening ??= this.open().finally(() => (this.opening = undefined)));
  }

  send(packet: OutgoingRequest, handler: ReplyHandler): void {
    if (this.options.producerOnlyMode) {
      handler.fail(new Error(invalidKafkaClientTopic(packet.pattern + KAFKA_REPLY_SUFFIX)));

      return;
    }

    const replyTopic = packet.pattern + KAFKA_REPLY_SUFFIX;
    // Serialized first: data JSON can't hold fails the send() at once.
    const record = serializeRecord(packet.data, markOf(this.wire));

    if (packet.credit && this.control) record.headers[CREDIT_HEADER] = String(packet.credit);

    withContextHeaders(record.headers, packet.headers);
    this.routes.set(packet.id, { handler, replyTopic, replyPartition: -1 });
    this.publishRequest(packet, record, replyTopic).catch((error: unknown) => {
      if (!this.routes.delete(packet.id)) return;

      handler.fail(
        error instanceof InvalidReplyTopicError
          ? error
          : connectionError('Could not publish', error),
      );
    });
  }

  cancel(id: string): void {
    this.routes.delete(id);
  }

  /** A ControlPacket to the control topic, keyed by its server (best effort). */
  private sendControl(topic: string, packet: ControlPacket, to: { address?: string }): void {
    if (!to.address || !this.producer) return;

    try {
      const message = controlRecord(topic, to.address, packet, this.wire.codec);

      this.producer.send({ messages: [message] }).catch(() => {});
    } catch {}
  }

  async emit(packet: OutgoingEvent): Promise<void> {
    const record = serializeRecord(packet.data, markOf(this.wire));

    withContextHeaders(record.headers, packet.headers);
    // An event's headers can't ask for a reply (they may come from forwarded data).
    delete record.headers[KafkaHeaders.REPLY_TOPIC];
    delete record.headers[KafkaHeaders.REPLY_PARTITION];
    // Encoded before connecting: a payload JSON can't hold fails at once, broker up or not.
    const message = toProduced(packet.pattern, record);

    if (!this.ready) await this.connect();

    try {
      await this.producer!.send({ messages: [message] });
    } catch (error) {
      throw connectionError('Could not publish', error);
    }
  }

  async close(): Promise<void> {
    this.generation++;
    this.ready = false;
    this.failAll(new RpcConnectionError('Client closed'));
    const { replies, consumer, producer } = this;

    this.replies = undefined;
    this.consumer = undefined;
    this.producer = undefined;
    await replies?.close();
    await consumer?.close(true).catch(() => {});
    await producer?.close(true).catch(() => {});
  }

  private async publishRequest(
    packet: OutgoingRequest,
    record: ReturnType<typeof serializeRecord>,
    replyTopic: string,
  ): Promise<void> {
    if (!this.ready) await this.connect();

    if (!this.replyTopics.has(replyTopic)) this.subscribeToResponseOf(packet.pattern);

    // Subscribed, and not mid-rebalance (the lowest partition may be about to move).
    await this.replies!.ready();
    const pending = this.routes.get(packet.id);

    // Timed out or cancelled meanwhile.
    if (!pending) return;

    const partition = this.replies?.partitionOf(replyTopic);

    if (partition === undefined) throw new InvalidReplyTopicError(replyTopic);

    pending.replyPartition = partition;
    record.headers[KafkaHeaders.CORRELATION_ID] = packet.id;
    record.headers[KafkaHeaders.REPLY_TOPIC] = replyTopic;
    record.headers[KafkaHeaders.REPLY_PARTITION] = String(partition);
    await this.producer!.send({ messages: [toProduced(packet.pattern, record)] });
  }

  private async open(): Promise<void> {
    const generation = this.generation;
    const { Consumer, Producer } = await loadKafka();
    const o = this.options;
    const clientId = clientIdOf(o, KAFKA_CLIENT_POSTFIX);
    const groupId = groupIdOf(o, KAFKA_CLIENT_POSTFIX);
    const producer = new Producer(producerOptions(o, clientId, false));
    let consumer: PlatformaticConsumer | undefined;
    let replies: KafkaReplyConsumer | undefined;

    try {
      await producer.listApis();

      if (!o.producerOnlyMode) {
        consumer = new Consumer({
          sessionTimeout: 30_000,
          rebalanceTimeout: 60_000,
          heartbeatInterval: 3000,
          ...consumerOptions(o, clientId, groupId, true),
          partitionAssigner: replyPartitionAssigner,
          // Each member's reply partitions, so the leader's assigner keeps them.
          protocolsMetadata: () => encodeReplyPartitions(replies?.replyPartitions ?? new Map()),
        });
        replies = new KafkaReplyConsumer(consumer, {
          message: (message) => this.onReply(message),
          assigned: (assignments) => this.assigned(assignments),
          failed: (error) => this.failAll(connectionError('The reply consumer failed', error)),
          warn,
        });

        for (const topic of this.replyTopics) replies.topics.add(topic);
      }

      if (generation !== this.generation) throw new RpcConnectionError('Client closed');

      this.producer = producer;
      this.consumer = consumer;
      this.replies = replies;

      if (replies && replies.topics.size > 0) await replies.subscribe();

      if (generation !== this.generation) throw new RpcConnectionError('Client closed');

      this.ready = true;
    } catch (error) {
      if (this.producer === producer) this.producer = undefined;

      if (this.consumer === consumer) this.consumer = undefined;

      if (this.replies === replies) this.replies = undefined;

      await replies?.close();
      await consumer?.close(true).catch(() => {});
      await producer.close(true).catch(() => {});
      throw connectionError('Could not connect to Kafka', explainGroupError(error, groupId));
    }
  }

  /** A rebalance: requests whose reply partition is no longer this client's fail. */
  private assigned(assignments: GroupAssignment[]): void {
    for (const [id, pending] of this.routes) {
      if (pending.replyPartition < 0) continue;

      if (isAssigned(assignments, pending.replyTopic, pending.replyPartition)) continue;

      this.routes.delete(id);
      pending.handler.fail(new RpcConnectionError('Connection closed'));
    }
  }

  private onReply(message: PlatformaticMessage): void {
    let parsed;

    try {
      parsed = this.parser.parse(message);
    } catch (error) {
      // Too large to decode: fail the request it answers, by the raw header.
      const id = rawHeaders(message)[KafkaHeaders.CORRELATION_ID];
      const key = Buffer.isBuffer(id) ? id.toString() : undefined;
      const pending = key === undefined ? undefined : this.routes.get(key);

      if (pending) {
        this.routes.delete(key!);
        pending.handler.fail(error as Error);
      }

      return;
    }

    const id = parsed.message.headers[KafkaHeaders.CORRELATION_ID];

    if (typeof id !== 'string') return;

    const pending = this.routes.get(id);

    if (!pending) return;

    const reply = deserializeReply(parsed.message, id);

    if (reply.err || reply.isDisposed) this.routes.delete(id);

    pending.handler.packet(reply);
  }

  private failAll(error: Error): void {
    const pending = [...this.routes.values()];

    this.routes.clear();

    for (const p of pending) p.handler.fail(error);
  }
}
