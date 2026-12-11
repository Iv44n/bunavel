import type { RmqTransportOptions } from '../../interfaces/rmq-options.interface';
import { exchangeOf, noAssertOf, queueOf } from './rmq-connection';
import type { AmqpChannel, ChannelWrapper, PublishOptions } from './rmq-package';
import { assertPublishOptions, publishFailure } from './rmq-publish-options';

/** Declares what a client publishes to: the queue (or exchange), and the prefetch. */
export async function declareClientChannel(ch: AmqpChannel, o: RmqTransportOptions): Promise<void> {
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
}

/** To the queue, or with `wildcards` / fanout to the exchange keyed by the pattern. */
export function publishTo(
  channel: ChannelWrapper,
  o: RmqTransportOptions,
  content: Buffer,
  options: PublishOptions,
  pattern: string,
): Promise<unknown> {
  const viaExchange = o.wildcards === true || o.exchangeType === 'fanout';

  assertPublishOptions(options, viaExchange ? pattern : undefined);
  const published = viaExchange
    ? channel.publish(exchangeOf(o), pattern, content, options)
    : channel.sendToQueue(queueOf(o), content, options);

  return publishFailure(published, content);
}

/** The client's `headers`, then the record's on top; undefined when neither sets any. */
export function clientHeaders(
  o: RmqTransportOptions,
  options: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const own = options?.headers as Record<string, unknown> | undefined;

  if (!own && !o.headers) return undefined;

  return { ...o.headers, ...own };
}
