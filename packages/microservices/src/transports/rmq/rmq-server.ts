import type { RmqTransportOptions } from '../../interfaces/rmq-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { MessageDispatcher, ServerTransport } from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import { ReplyClosedError } from '../../server/reply-errors';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { exchangeOf, noAssertOf, openManager, queueOf, setupError } from './rmq-connection';
import { RmqControlQueue } from './rmq-control';
import { RmqDeliveryHandler } from './rmq-delivery';
import type { AmqpChannel, ChannelWrapper, ConnectionManager } from './rmq-package';
import { guardPublishes, publishFailure } from './rmq-publish-options';
import { RmqSettlements } from './rmq-settlements';
import { RMQ_DEFAULT_PREFETCH_COUNT, RMQ_DEFAULT_QUEUE } from './rmq.constants';

/**
 * The RabbitMQ transport's server, on amqplib and amqp-connection-manager: asserts the queue
 * (and, with `wildcards` or an `exchange`, the exchange and its bindings), sets
 * `prefetchCount` and consumes, again after every reconnect. Replies go to each request's
 * `replyTo` with its `correlationId`.
 *
 * Draining cancels the consumer first, so the broker sends nothing more; a delivery already
 * on its way is requeued (with `noAck: false`) rather than refused. Handlers in flight then
 * finish (and ack) before the channel closes, and the broker redelivers whatever is left
 * unacknowledged when it does.
 */
export class RmqServerTransport implements ServerTransport {
  readonly name = 'RMQ';
  private manager: ConnectionManager | undefined;
  private channel: ChannelWrapper | undefined;
  private consumer: { channel: AmqpChannel; tag: string } | undefined;
  private deliveries: RmqDeliveryHandler | undefined;
  private control: RmqControlQueue | undefined;
  private readonly settlements = new RmqSettlements();
  private stopped = false;
  /** Fails a listen() still waiting for the broker (close() was called). */
  private abortListen: ((error: Error) => void) | undefined;

  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;

  constructor(
    private readonly options: RmqTransportOptions,
    private readonly logger: ServerLogger,
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'RMQ');
  }

  /** Whether the broker connection is up now. */
  get connected(): boolean {
    return this.manager?.isConnected() ?? false;
  }

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    this.stopped = false;
    const { manager, lastDrop } = await openManager(this.options, (message) =>
      this.logger.debug?.(message),
    );

    this.manager = manager;
    const control = (this.control = new RmqControlQueue(dispatcher, this.logger, this.wire));

    this.deliveries = new RmqDeliveryHandler(
      this.options,
      dispatcher,
      routes,
      this.settlements,
      this.logger,
      (queue, content, options) =>
        this.channel
          ? publishFailure(this.channel.sendToQueue(queue, content, options), content)
          : Promise.reject(new ReplyClosedError()),
      () => this.stopped,
      (native) => control.current(native),
      this.wire,
    );
    manager.on('disconnect', ({ err }) => {
      this.consumer = undefined;

      if (!this.stopped)
        this.logger.warn(
          `RMQ: disconnected from the broker; reconnecting (${err?.message ?? 'closed'})`,
        );
    });
    manager.on('blocked', ({ reason }) =>
      this.logger.warn(`RMQ: the broker has blocked the connection (flow control): ${reason}`),
    );
    manager.on('error', (error) => this.logger.error('RMQ: connection error', error));

    try {
      control.open(manager);
      await this.connect(manager, routes, lastDrop);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  /** Resolves once the channel consumes, or rejects after `maxConnectionAttempts` failures. */
  private connect(
    manager: ConnectionManager,
    routes: readonly string[],
    lastDrop: () => Error | undefined,
  ): Promise<void> {
    const max = this.options.maxConnectionAttempts ?? -1;

    return new Promise((resolve, reject) => {
      let settled = false;
      let attempts = 0;

      const fail = (error: unknown) => {
        this.abortListen = undefined;

        if (settled) return;

        settled = true;
        reject(error);
      };

      this.abortListen = fail;
      manager.on('connectFailed', ({ err }) => {
        if (settled) return this.logger.warn(`RMQ: reconnect failed: ${err?.message ?? 'unknown'}`);

        if (max !== -1 && ++attempts >= max)
          fail(
            new Error(`RMQ: could not connect to the broker: ${err?.message ?? 'unknown'}`, {
              cause: err,
            }),
          );
      });
      const channel = (this.channel = manager.createChannel({
        json: false,
        confirm: this.options.confirm !== false,
        setup: async (ch) => {
          await this.setup(ch, routes);

          if (!settled) {
            settled = true;
            this.abortListen = undefined;
            resolve();
          }
        },
      }));

      // The wrapper emits 'error' when setup throws; before listen() resolves, that fails it.
      channel.on('error', (error) => {
        if (settled) this.logger.error('RMQ: channel setup failed', error);
        else fail(setupError(error, lastDrop()));
      });
    });
  }

  /** Sets up queue, exchange and bindings, prefetch and consume. Runs on every connect. */
  private async setup(ch: AmqpChannel, routes: readonly string[]): Promise<void> {
    if (this.stopped) return;

    guardPublishes(ch);
    const o = this.options;
    let queue = queueOf(o);

    if (queue === RMQ_DEFAULT_QUEUE || !noAssertOf(o))
      ({ queue } = await ch.assertQueue(queue, o.queueOptions ?? {}));

    const exchange = exchangeOf(o);

    if (o.exchange || o.wildcards || (o.exchangeType === 'fanout' && exchange)) {
      await ch.assertExchange(exchange, o.exchangeType ?? 'topic', {
        durable: true,
        arguments: o.exchangeArguments ?? {},
      });

      if (o.routingKey || o.exchangeType === 'fanout')
        await ch.bindQueue(queue, exchange, o.exchangeType === 'fanout' ? '' : o.routingKey!);

      if (o.wildcards)
        await Promise.all(routes.map((route) => ch.bindQueue(queue, exchange, route)));
    }

    await ch.prefetch(
      o.prefetchCount ?? RMQ_DEFAULT_PREFETCH_COUNT,
      o.isGlobalPrefetchCount ?? false,
    );

    if (this.stopped) return;

    const deliveries = this.deliveries!;

    if (!deliveries.noAck) this.settlements.record(ch);

    const { consumerTag } = await ch.consume(
      queue,
      (message) => {
        // amqplib passes null once the broker cancels the consumer (its queue was deleted).
        if (message === null) return this.consumerCancelled(ch, routes);

        deliveries.handle(message, ch);
      },
      { noAck: deliveries.noAck, consumerTag: o.consumerTag },
    );

    this.consumer = { channel: ch, tag: consumerTag };

    // Draining started while consume() was on its way: cancel what it just started.
    if (this.stopped) return void (await this.cancelConsumer());
  }

  private consumerCancelled(ch: AmqpChannel, routes: readonly string[]): void {
    this.consumer = undefined;

    if (this.stopped) return;

    this.logger.warn('RMQ: the broker cancelled the consumer; consuming again');
    this.setup(ch, routes).catch((error: unknown) =>
      this.logger.error('RMQ: could not consume again', error),
    );
  }

  private async cancelConsumer(): Promise<void> {
    const consumer = this.consumer;

    this.consumer = undefined;
    // A closed channel receives nothing either way.
    await consumer?.channel.cancel(consumer.tag).catch(() => {});
  }

  /** Cancel the consumer: the broker sends no more. Replies still publish on the channel. */
  async stopAccepting(): Promise<void> {
    this.stopped = true;
    await this.cancelConsumer();
  }

  /** The channel first (amqplib settles its close on the broker's reply), then the connection. */
  async close(): Promise<void> {
    await this.stopAccepting();
    this.abortListen?.(new Error('RMQ: the server was closed before it connected'));
    const channel = this.channel;
    const manager = this.manager;

    await this.control?.close();
    this.control = undefined;
    this.channel = undefined;
    this.manager = undefined;
    await channel
      ?.close()
      .catch((error: unknown) => this.logger.error('RMQ: channel close failed', error));
    await manager
      ?.close()
      .catch((error: unknown) => this.logger.error('RMQ: connection close failed', error));
  }
}
