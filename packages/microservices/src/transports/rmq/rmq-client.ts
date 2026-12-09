import { RpcConnectionError } from '../../exceptions/client.errors';
import type { ControlPacket, WritePacket } from '../../interfaces/packet.interface';
import type { RmqTransportOptions } from '../../interfaces/rmq-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { markOf, markRmq, readReply } from './rmq-marker';
import { sendControl } from './rmq-control';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import { DEFAULT_CONNECT_TIMEOUT } from '../../microservices.constants';
import { withTimeout } from '../../utils/with-timeout';
import {
  exchangeOf,
  maxMessageSizeOf,
  noAssertOf,
  openManager,
  packetTooLong,
  queueOf,
  rmqUrls,
  setupError,
} from './rmq-connection';
import type {
  AmqpChannel,
  AmqpMessage,
  ChannelWrapper,
  ConnectionManager,
  PublishOptions,
} from './rmq-package';
import {
  assertPublishOptions,
  connectionError,
  guardPublishes,
  publishFailure,
} from './rmq-publish-options';
import { encodeOutgoing as encode, type Encoded } from './rmq-record';
import { marksEnvelope } from '../../wire/wire-marker';
import { RMQ_DEFAULT_NOACK, RMQ_DEFAULT_PERSISTENT, RMQ_REPLY_QUEUE } from './rmq.constants';

/**
 * The RabbitMQ transport's client: publishes requests to the queue (or,
 * with `wildcards` or a fanout exchange, to the exchange with the pattern as routing key),
 * with `replyTo` and a `correlationId`, and reads replies from RabbitMQ's direct reply-to
 * queue on the same channel. Replies are matched by correlation id.
 *
 * A direct reply-to reply only reaches the channel that sent the request, so when the
 * connection drops every request already published fails with RpcConnectionError (with
 * `confirm: false` too, whatever the reply queue: it may never have arrived). Requests still
 * queued in amqp-connection-manager go out after the reconnect and are answered then. Until
 * it is back send() and emit() fail at once; amqp-connection-manager reconnects on its own.
 */
export class RmqClientTransport implements ClientTransport {
  private manager: ConnectionManager | undefined;
  private channel: ChannelWrapper | undefined;
  private opening: Promise<void> | undefined;
  private ready = false;
  /** Bumped by close(), so an open() it overlapped gives up. */
  private generation = 0;
  /** Requests waiting for replies; `sent` once their publish resolved (the broker has them). */
  private readonly routes = new Map<string, { handler: ReplyHandler; sent: boolean }>();
  private readonly replyQueue: string;
  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;

  constructor(
    private readonly options: RmqTransportOptions = {},
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'RMQ');
    this.replyQueue = options.replyQueue ?? RMQ_REPLY_QUEUE;
  }

  get connected(): boolean {
    return this.ready && (this.manager?.isConnected() ?? false);
  }

  /** Connect, or check the connection is up: rejects with RpcConnectionError if it isn't. */
  connect(): Promise<void> {
    if (this.ready) {
      if (this.manager?.isConnected()) return Promise.resolve();
      return Promise.reject(
        new RpcConnectionError('The RabbitMQ connection was lost; reconnecting'),
      );
    }
    return (this.opening ??= this.open().finally(() => (this.opening = undefined)));
  }

  send(packet: OutgoingRequest, handler: ReplyHandler): void {
    // Serialized first: a BigInt or a cycle throws JSON's TypeError now, connected or not.
    const encoded = encode(packet, this.wire.codec, marksEnvelope(this.wire));
    const route = { handler, sent: false };
    this.routes.set(packet.id, route);
    this.publishRequest(packet, encoded)
      .then(() => (route.sent = true))
      .catch((error: unknown) => {
        if (this.routes.delete(packet.id))
          handler.fail(connectionError('Could not publish', error));
      });
  }

  cancel(id: string): void {
    this.routes.delete(id);
  }

  /** A ControlPacket to the server's own queue, the address it named. */
  control(packet: ControlPacket, to: { address?: string }): void {
    sendControl(this.channel, packet, to.address, this.wire);
  }

  async emit(packet: OutgoingEvent): Promise<void> {
    const { content, options } = encode(packet, this.wire.codec, marksEnvelope(this.wire));
    await this.connect();
    try {
      await this.publish(
        content,
        this.mark({ persistent: this.persistent, ...options, headers: this.headers(options) }),
        packet.pattern,
      );
    } catch (error) {
      throw connectionError('Could not publish', error);
    }
  }

  async close(): Promise<void> {
    this.generation++;
    this.ready = false;
    this.failAll(new RpcConnectionError('Client closed'));
    const channel = this.channel;
    const manager = this.manager;
    this.channel = undefined;
    this.manager = undefined;
    // The channel first: amqplib settles its close on the broker's reply.
    await channel?.close().catch(() => {});
    await manager?.close().catch(() => {});
  }

  private async open(): Promise<void> {
    const generation = this.generation;
    const { manager, lastDrop } = await openManager(this.options);
    if (generation !== this.generation) {
      await manager.close().catch(() => {});
      throw new RpcConnectionError('Client closed');
    }
    this.manager = manager;
    manager.on('error', () => {});
    manager.on('disconnect', () => {
      // A direct reply-to reply goes only to the channel that sent the request, which is gone.
      // Unconfirmed, a request may never have reached the broker, whatever the reply queue.
      // One still queued in the wrapper goes out after the reconnect: it isn't failed.
      if (this.manager !== manager) return;
      if (this.replyQueue === RMQ_REPLY_QUEUE || this.options.confirm === false)
        this.failAll(new RpcConnectionError('The RabbitMQ connection was lost'), true);
    });
    const channel = (this.channel = manager.createChannel({
      json: false,
      confirm: this.options.confirm !== false,
      setup: (ch) => this.setup(ch),
    }));
    const failed = new Promise<never>((_, reject) => {
      let failures = 0;
      manager.on('connectFailed', ({ err }) => {
        // Each URL once before giving up.
        if (!this.ready && ++failures >= rmqUrls(this.options).length)
          reject(err ?? new Error('connect failed'));
      });
      channel.on('error', (error) => reject(setupError(error, lastDrop())));
    });
    failed.catch(() => {});
    const timeout = this.options.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT;
    const timedOut = Symbol('timeout');
    try {
      const result = await withTimeout(
        Promise.race([channel.waitForConnect(), failed]),
        timeout,
        timedOut,
      );
      if (result === timedOut) throw new Error(`no connection after ${timeout}ms`);
      if (generation !== this.generation) throw new Error('Client closed');
      this.ready = true;
    } catch (error) {
      // Don't leave the manager reconnecting in the background.
      if (this.manager === manager) {
        this.manager = undefined;
        this.channel = undefined;
      }
      await channel.close().catch(() => {});
      await manager.close().catch(() => {});
      throw connectionError('Could not connect to RabbitMQ', error);
    }
  }

  /** Sets up the channel: the queue (or exchange), prefetch, the reply consumer. */
  private async setup(ch: AmqpChannel): Promise<void> {
    guardPublishes(ch);
    const o = this.options;
    if (!o.wildcards && o.exchangeType !== 'fanout') {
      if (!noAssertOf(o)) await ch.assertQueue(queueOf(o), o.queueOptions ?? {});
      if (o.exchange && o.routingKey) await ch.bindQueue(queueOf(o), o.exchange, o.routingKey);
    } else {
      await ch.assertExchange(exchangeOf(o), o.exchangeType ?? 'topic', {
        durable: true,
        arguments: o.exchangeArguments ?? {},
      });
    }
    await ch.prefetch(o.prefetchCount || 0, o.isGlobalPrefetchCount || false);
    await this.consumeReplies(ch);
  }

  private async consumeReplies(ch: AmqpChannel): Promise<void> {
    // Direct reply-to is consumed in no-ack mode only; a queue of your own follows `noAck`.
    const noAck = this.replyQueue === RMQ_REPLY_QUEUE || (this.options.noAck ?? RMQ_DEFAULT_NOACK);
    await ch.consume(
      this.replyQueue,
      (message) => {
        if (message === null) {
          // The broker cancelled the consumer: replies to it are lost.
          if (this.replyQueue === RMQ_REPLY_QUEUE)
            this.failAll(new RpcConnectionError('The reply consumer was cancelled'));
          this.consumeReplies(ch).catch(() => {});
          return;
        }
        if (!noAck) ch.ack(message);
        this.onReply(message);
      },
      { noAck },
    );
  }

  private onReply(message: AmqpMessage): void {
    const id = message.properties.correlationId;
    const handler = typeof id === 'string' ? this.routes.get(id)?.handler : undefined;
    if (!handler) return;
    if (message.content.length > maxMessageSizeOf(this.options)) {
      this.routes.delete(id!);
      return handler.fail(new Error(packetTooLong(message.content.length)));
    }
    const read = readReply(this.wire, message);
    if ('error' in read) {
      this.routes.delete(id!);
      return handler.fail(read.error);
    }
    const packet = read.value;
    if (typeof packet !== 'object' || packet === null) return;
    const reply = packet as WritePacket;
    if (reply.isDisposed || reply.err) this.routes.delete(id!);
    handler.packet(reply);
  }

  private async publishRequest(
    request: OutgoingRequest,
    { content, options }: Encoded,
  ): Promise<void> {
    await this.connect();
    // Timed out or cancelled while connecting.
    if (!this.routes.has(request.id)) return;
    await this.publish(
      content,
      this.mark({
        replyTo: this.replyQueue,
        persistent: this.persistent,
        ...options,
        headers: this.headers(options),
        correlationId: request.id,
      }),
      request.pattern,
    );
  }

  /** To the queue, or with `wildcards` / fanout to the exchange keyed by the pattern. */
  private publish(content: Buffer, options: PublishOptions, pattern: string): Promise<unknown> {
    const channel = this.channel;
    if (!channel) return Promise.reject(new RpcConnectionError('Client closed'));
    const o = this.options;
    const viaExchange = o.wildcards === true || o.exchangeType === 'fanout';
    assertPublishOptions(options, viaExchange ? pattern : undefined);
    const published = viaExchange
      ? channel.publish(exchangeOf(o), pattern, content, options)
      : channel.sendToQueue(queueOf(o), content, options);
    return publishFailure(published, content);
  }

  /** Publish options with the native wire's marker (as they are on the 'nest' wire). */
  private mark(options: PublishOptions): PublishOptions {
    return markRmq(options, markOf(this.wire));
  }

  private get persistent(): boolean {
    return this.options.persistent ?? RMQ_DEFAULT_PERSISTENT;
  }

  /** The client's `headers`, then the record's on top; undefined when neither sets any. */
  private headers(
    options: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined {
    const own = options?.headers as Record<string, unknown> | undefined;
    if (!own && !this.options.headers) return undefined;
    return { ...this.options.headers, ...own };
  }

  /** Fails every request waiting for a reply, or with `sentOnly` those already published. */
  private failAll(error: Error, sentOnly = false): void {
    const failed: ReplyHandler[] = [];
    for (const [id, route] of this.routes) {
      if (sentOnly && !route.sent) continue;
      this.routes.delete(id);
      failed.push(route.handler);
    }
    for (const handler of failed) handler.fail(error);
  }
}
