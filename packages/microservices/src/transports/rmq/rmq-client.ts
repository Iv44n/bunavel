import { RpcConnectionError } from '../../exceptions/client.errors';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { RmqTransportOptions } from '../../interfaces/rmq-options.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import { DEFAULT_CONNECT_TIMEOUT } from '../../microservices.constants';
import { withTimeout } from '../../utils/with-timeout';
import {
  assertShortStrings,
  exchangeOf,
  maxMessageSizeOf,
  noAssertOf,
  openManager,
  packetTooLong,
  parseContent,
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
import { unwrapRecord } from './rmq-record';
import { RMQ_DEFAULT_NOACK, RMQ_DEFAULT_PERSISTENT, RMQ_REPLY_QUEUE } from './rmq.constants';

// A RangeError (a too-long short string) is the caller's mistake, not the connection's.
const connectionError = (what: string, error: unknown) =>
  error instanceof RpcConnectionError || error instanceof RangeError
    ? error
    : new RpcConnectionError(`${what}: ${(error as Error)?.message ?? String(error)}`, {
        cause: error,
      });

interface Encoded {
  content: Buffer;
  options: Record<string, unknown> | undefined;
}

/** The packet as the message body, an RmqRecord's options apart. */
function encode(packet: OutgoingRequest | OutgoingEvent): Encoded {
  const { packet: body, options } = unwrapRecord(packet, 'data');
  return { content: Buffer.from(JSON.stringify(body)), options };
}

/**
 * The RabbitMQ transport's client: publishes requests to the queue (or,
 * with `wildcards` or a fanout exchange, to the exchange with the pattern as routing key),
 * with `replyTo` and a `correlationId`, and reads replies from RabbitMQ's direct reply-to
 * queue on the same channel. Replies are matched by correlation id.
 *
 * A direct reply-to reply only reaches the channel that sent the request, so when the
 * connection drops every request in flight fails with RpcConnectionError, and until it is
 * back send() and emit() fail at once; amqp-connection-manager reconnects on its
 * own.
 */
export class RmqClientTransport implements ClientTransport {
  private manager: ConnectionManager | undefined;
  private channel: ChannelWrapper | undefined;
  private opening: Promise<void> | undefined;
  private ready = false;
  /** Bumped by close(), so an open() it overlapped gives up. */
  private generation = 0;
  private readonly routes = new Map<string, ReplyHandler>();
  private readonly replyQueue: string;

  constructor(private readonly options: RmqTransportOptions = {}) {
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
    const encoded = encode(packet);
    this.routes.set(packet.id, handler);
    this.publishRequest(packet, encoded).catch((error: unknown) => {
      if (this.routes.delete(packet.id)) handler.fail(connectionError('Could not publish', error));
    });
  }

  cancel(id: string): void {
    this.routes.delete(id);
  }

  async emit(packet: OutgoingEvent): Promise<void> {
    const { content, options } = encode(packet);
    await this.connect();
    try {
      await this.publish(
        content,
        { persistent: this.persistent, ...options, headers: this.headers(options) },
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
      if (this.manager === manager && this.replyQueue === RMQ_REPLY_QUEUE)
        this.failAll(new RpcConnectionError('The RabbitMQ connection was lost'));
    });
    const channel = (this.channel = manager.createChannel({
      json: false,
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
    const handler = typeof id === 'string' ? this.routes.get(id) : undefined;
    if (!handler) return;
    if (message.content.length > maxMessageSizeOf(this.options)) {
      this.routes.delete(id!);
      return handler.fail(new Error(packetTooLong(message.content.length)));
    }
    const packet = parseContent(message.content);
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
      {
        replyTo: this.replyQueue,
        persistent: this.persistent,
        ...options,
        headers: this.headers(options),
        correlationId: request.id,
      },
      request.pattern,
    );
  }

  /** To the queue, or with `wildcards` / fanout to the exchange keyed by the pattern. */
  private publish(content: Buffer, options: PublishOptions, pattern: string): Promise<unknown> {
    const channel = this.channel;
    if (!channel) return Promise.reject(new RpcConnectionError('Client closed'));
    const o = this.options;
    const viaExchange = o.wildcards === true || o.exchangeType === 'fanout';
    assertShortStrings(options, viaExchange ? pattern : undefined);
    return viaExchange
      ? channel.publish(exchangeOf(o), pattern, content, options)
      : channel.sendToQueue(queueOf(o), content, options);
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

  private failAll(error: Error): void {
    const handlers = [...this.routes.values()];
    this.routes.clear();
    for (const handler of handlers) handler.fail(error);
  }
}
