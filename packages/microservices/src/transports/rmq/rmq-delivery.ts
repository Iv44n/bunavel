import { RmqContext } from '../../context/rmq.context';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { RmqTransportOptions } from '../../interfaces/rmq-options.interface';
import type { MessageDispatcher, SettleFn, StreamPeer } from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import {
  ReplyClosedError,
  ReplySerializationError,
  serializeReply,
} from '../../server/reply-errors';
import { resolveRoute } from '../../server/resolve-route';
import { exchangeOf, isTooLong, maxMessageSizeOf, packetTooLong, queueOf } from './rmq-connection';
import { codecLabel, decodeOrText, toBuffer } from '../../wire/codec-io';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import type { Readable } from '../../wire/wire-marker';
import { markRmq, replyMarkOf, rmqReading } from './rmq-marker';
import { readEnvelope } from '../../wire/wire-marker';

const NEST: Readable = { kind: 'nest', codec: jsonCodec };

import type { AmqpChannel, AmqpMessage, PublishOptions } from './rmq-package';
import { assertPublishOptions, RmqOptionTypeError } from './rmq-publish-options';
import { unwrapRecord } from './rmq-record';
import type { RmqSettlements } from './rmq-settlements';
import { isWildcardPattern, RmqTopicIndex } from './rmq-wildcards';
import { RMQ_DEFAULT_NOACK, rmqNoEventHandler, rmqNoMessageHandler } from './rmq.constants';

/**
 * Publishes a reply on the server's channel wrapper: resolves on the broker's confirm, or
 * with `confirm: false` once amqplib takes it (waiting while the channel's buffer is full).
 */
export type PublishReply = (
  queue: string,
  content: Buffer,
  options: PublishOptions,
) => Promise<unknown>;

/**
 * Turns one delivery into a dispatch: skips an
 * oversized body, resolves `wildcards` patterns, nacks (without requeue) what no handler
 * takes when `noAck` is false, publishes replies to the request's `replyTo` with its
 * `correlationId`, and with `nackOnInternalError` nacks the message of a handler that fails
 * internally. Everything else (routing, the pipeline, streaming, draining) is the server's.
 */
export class RmqDeliveryHandler {
  readonly noAck: boolean;
  private readonly exact: Set<string>;
  private readonly wildcards: RmqTopicIndex;
  /** The queue's own binding key, when `routingKey` is set. */
  private readonly bindingKey: RmqTopicIndex;

  constructor(
    private readonly options: RmqTransportOptions,
    private readonly dispatcher: MessageDispatcher,
    routes: readonly string[],
    private readonly settlements: RmqSettlements,
    private readonly logger: ServerLogger,
    private readonly publish: PublishReply,
    /**
     * Whether the server is draining (its consumer cancelled). Deliveries the broker sent
     * before the consumer was registered (a backlog, at startup or after a reconnect) arrive
     * before consume() resolves, so this is the only state that turns them away.
     */
    private readonly draining: () => boolean,
    /** Who requests come from, for streams their clients pace (see RmqControlQueue). */
    private readonly peer: (native: boolean) => StreamPeer | undefined = () => undefined,
    /** The wire it speaks: what message bodies are encoded with, and how they are marked. */
    private readonly wire: ResolvedWire = { wire: 'nest', codec: jsonCodec },
  ) {
    this.noAck = options.noAck ?? RMQ_DEFAULT_NOACK;
    this.exact = new Set(routes);
    this.wildcards = new RmqTopicIndex(options.wildcards ? routes.filter(isWildcardPattern) : []);
    this.bindingKey = new RmqTopicIndex(options.routingKey ? [options.routingKey] : []);
  }

  handle(message: AmqpMessage, channel: AmqpChannel): void {
    // Draining: leave it to another consumer (or this one, after a restart) rather than
    // answer "shutting down"; with noAck the broker has dropped it already, so dispatch.
    if (!this.noAck && this.draining()) {
      this.settlements.settle(channel, message, { requeue: true });

      return;
    }

    const { content, properties, fields } = message;

    if (content.length > maxMessageSizeOf(this.options))
      return this.skipOversized(message, channel);

    const found = rmqReading(this.wire, properties);

    if (found.kind === 'refused') return this.refuse(message, channel, found.reason);

    let raw: unknown;

    try {
      raw = decodeOrText(found.codec, content);
    } catch {
      this.logger.warn(`RMQ: dropped a message that is not ${codecLabel(found.codec)}`);

      if (!this.noAck) this.nack(message, channel);

      return;
    }

    const reading = readEnvelope(this.wire, found, raw);
    const wirePattern = (raw as { pattern?: unknown } | null)?.pattern;
    const pattern = typeof wirePattern === 'string' ? wirePattern : JSON.stringify(wirePattern);
    // As the server routes it (a string with a handler of its own, '1e3', is that route).
    const direct = resolveRoute(wirePattern, (r) => this.exact.has(r));
    let route = direct;

    if (!this.exact.has(route)) route = this.wildcards.match(route) ?? route;

    const known = this.exact.has(route);

    if (!this.isPatternOfRoutingKey(known ? route : undefined, fields)) {
      this.logger.warn(
        `RMQ: message dropped: its pattern does not name the handler of its routing key "${fields.routingKey}"`,
      );

      if (!this.noAck) this.nack(message, channel);

      return;
    }

    const isEvent =
      typeof raw !== 'object' || raw === null || (raw as { id?: unknown }).id === undefined;

    if (!known && !this.noAck && typeof raw === 'object' && raw !== null && 'pattern' in raw) {
      this.logger.warn(isEvent ? rmqNoEventHandler(pattern) : rmqNoMessageHandler(pattern));
      this.nack(message, channel);

      // A request is still answered (NO_MESSAGE_HANDLER), by the dispatcher.
      if (isEvent) return;
    }

    const packet = known && route !== direct ? { ...(raw as object), pattern: route } : raw;
    const { replyTo, correlationId } = properties;
    const reply = (out: WritePacket) => this.reply(out, replyTo, correlationId, reading);
    const context = () => new RmqContext([message, channel, pattern], this.settlements, this.noAck);

    this.dispatcher.dispatch(
      packet,
      context,
      reply,
      this.settler(message, channel),
      undefined,
      this.peer(reading.kind === 'native'),
    );
  }

  private settler(message: AmqpMessage, channel: AmqpChannel): SettleFn | undefined {
    if (this.noAck) return undefined;

    const nackInternal = this.options.nackOnInternalError === true;

    return ({ handled, internalError, rejected }) => {
      // Dropped or refused by the dispatcher: requeued if the server is draining (another
      // consumer takes it), else dead-lettered, so it doesn't hold a prefetch slot forever.
      if (!handled) this.settlements.settle(channel, message, { requeue: this.draining() });
      // Refused before the handler ran (guard, validation): no handler will ack it, and
      // left unacked, N such messages would stall a consumer with prefetchCount N.
      else if (rejected) this.nack(message, channel);
      else if (internalError && nackInternal) this.nack(message, channel);
    };
  }

  /**
   * Publishes a reply, as its request was read: a request of the 'nest' wire is answered in it
   * (JSON, no marker).
   */
  private reply(
    out: WritePacket,
    replyTo: unknown,
    correlationId: unknown,
    reading: Readable = NEST,
  ): Promise<unknown> | void {
    if (typeof replyTo !== 'string' || replyTo === '') return;

    // Both come from the request: amqplib can't encode a longer one.
    if (isTooLong(replyTo) || isTooLong(correlationId)) {
      this.logger.error(
        'RMQ: dropped a reply whose "replyTo" or "correlationId" is longer than 255 bytes',
      );

      return;
    }

    const { packet, options } = unwrapRecord(out, 'response');
    // Serialized synchronously: a reply JSON can't hold throws before anything is sent.
    const content = toBuffer(serializeReply(packet, reading.codec));
    const marked = replyMarkOf(reading);
    const publishOptions = markRmq(
      { ...options, correlationId: correlationId as string | undefined },
      marked,
    );

    try {
      assertPublishOptions(publishOptions, undefined);
    } catch (error) {
      // An RmqRecord option amqplib can't encode: answered with an internal error instead.
      throw new ReplySerializationError(error);
    }

    return this.publish(replyTo, content, publishOptions).catch((error: unknown) => {
      if (error instanceof RmqOptionTypeError) throw new ReplySerializationError(error);

      throw this.draining() ? new ReplyClosedError() : error;
    });
  }

  /**
   * A message this side can't read (another wire version or codec): logged, nacked, and a
   * request answered in the 'nest' format (JSON, no marker), which every client reads.
   */
  private refuse(message: AmqpMessage, channel: AmqpChannel, reason: string): void {
    this.logger.warn(`${reason}: dropped a message`);

    if (!this.noAck) this.nack(message, channel);

    const { replyTo, correlationId } = message.properties;
    const sent = this.reply(
      { id: correlationId, err: reason, status: 'error' } as WritePacket,
      replyTo,
      correlationId,
    );

    sent?.catch((e: unknown) => this.logger.error('RMQ: could not reply', e));
  }

  /** An oversized message is never parsed (JSON.parse of a huge body can exhaust the heap). */
  private skipOversized(message: AmqpMessage, channel: AmqpChannel): void {
    const error = packetTooLong(message.content.length);

    this.logger.error(`RMQ: message skipped (queue "${queueOf(this.options)}"): ${error}`);

    if (!this.noAck) this.nack(message, channel);

    const { replyTo, correlationId } = message.properties;
    const sent = this.reply(
      { id: correlationId, err: error, status: 'error' } as WritePacket,
      replyTo,
      correlationId,
    );

    sent?.catch((e: unknown) => this.logger.error('RMQ: could not reply', e));
  }

  /** Nacks without requeue (dead-lettered, or dropped), unless the handler settled it. */
  private nack(message: AmqpMessage, channel: AmqpChannel): void {
    this.settlements.settle(channel, message, { requeue: false });
  }

  /**
   * With `wildcards`, the queue is bound once per handler pattern, so the broker routed the
   * message by its routing key (what topic permissions check), while the handler is picked
   * by the pattern in the body: check they name the same handler.
   */
  private isPatternOfRoutingKey(route: string | undefined, fields: AmqpMessage['fields']): boolean {
    const o = this.options;

    if (!o.wildcards || !fields.exchange || typeof fields.routingKey !== 'string') return true;

    const type = o.exchangeType ?? 'topic';

    if (fields.exchange !== exchangeOf(o) || (type !== 'topic' && type !== 'direct')) return true;

    if (this.bindingKey.match(fields.routingKey) !== undefined) return true;

    return route === this.routeOfKey(fields.routingKey);
  }

  /** The handler route a routing key names, read as the broker routed it (not as JSON). */
  private routeOfKey(routingKey: string): string | undefined {
    if (this.exact.has(routingKey)) return routingKey;

    return this.wildcards.match(routingKey);
  }
}
