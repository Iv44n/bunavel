import { RedisContext } from '../../context/redis.context';
import type { TextCodec } from '../../interfaces/codec.interface';
import type { RedisTransportOptions } from '../../interfaces/microservice-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { MessageDispatcher, ServerTransport } from '../../interfaces/transport.interface';
import { DEFAULT_CONNECT_TIMEOUT, DEFAULT_MAX_BUFFER_SIZE } from '../../microservices.constants';
import type { ServerLogger } from '../../server/microservice-server';
import { serializeReply } from '../../server/reply-errors';
import { codecLabel, textCodec } from '../../wire/codec-io';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { RecentRequests } from './recent-requests';
import { openRedis, redisUrl, type RedisConnection, type Resolve } from './redis-connection';
import { RespPatternSubscriber, type PatternSubscriber } from './redis-pattern-subscriber';
import {
  DEFAULT_MAX_WILDCARD_CHANNEL_LENGTH,
  RedisWildcardRouter,
  REPLY_SUFFIX,
} from './redis-wildcards';

/** Channels a skipped-oversized warning is logged for, at most (then one last warning). */
const MAX_OVERSIZED_WARNINGS = 1000;

/** Each server's own channel for ControlPackets is this plus a random id. */
const CONTROL_PREFIX = 'bunavel.control.';

/** The channel the Redis transport replies on. */
export const replyChannel = (channel: string): string => `${channel}${REPLY_SUFFIX}`;

/**
 * The Redis transport's server, on Bun's Redis client through RedisPubSub: subscribes to each
 * pattern's channel and publishes replies on `<channel>.reply` (one JSON packet per message).
 * Delivery is Redis pub/sub's: at most once, to every server subscribed. A request id seen
 * again on the same channel within about 10 to 30 s (a client publishing it again: see
 * RedisClientTransport and RecentRequests) is dropped, with a warning.
 *
 * With `wildcards: true`, each pattern is subscribed as a glob (PSUBSCRIBE: `users.*`) on a
 * connection of its own, a request is handled under the pattern it matched, and replies go
 * to the channel it came on (`users.created.reply`). See RedisWildcardRouter.
 */
export class RedisServerTransport implements ServerTransport {
  readonly name = 'REDIS';
  private connection: RedisConnection | undefined;
  private unsubscribes: Array<() => Promise<void>> = [];
  private patterns: PatternSubscriber | undefined;
  private readonly recent = new RecentRequests();
  /**
   * Where clients pacing a streamed reply send their ControlPackets: a channel of this
   * server's own, told to them in `flow` (request channels are shared by every server).
   */
  private peer = { controlAddress: '' };
  private controlOff: (() => Promise<void>) | undefined;
  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;
  private readonly codec: TextCodec;

  constructor(
    private readonly options: RedisTransportOptions,
    private readonly logger: ServerLogger,
    private readonly resolve?: Resolve,
    wire: WireOptions<TextCodec> = {},
  ) {
    this.wire = resolveWire(wire, 'REDIS');
    this.codec = textCodec(this.wire, 'REDIS');

    if (options.wildcards && options.connection !== undefined)
      throw new Error(
        'Redis microservice: `wildcards` subscribes on a connection of its own; give `url` (or host/port), not `connection`',
      );
  }

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    const conn = (this.connection = await openRedis(
      this.options,
      this.resolve,
      'microservices:server',
    ));
    const pubsub = conn.pubsub;

    const receive = (packet: unknown, channel: string, duplicateExpected = false) => {
      const id = (packet as { id?: unknown } | null)?.id;

      if (this.recent.repeated(channel, id)) {
        const dropped = `REDIS: dropped a request on "${channel}" whose id (${String(id)}) came moments ago: a duplicate`;

        // Expected where several patterns may answer (Redis builds disagree on the channel).
        return duplicateExpected ? this.logger.debug?.(dropped) : this.logger.warn(dropped);
      }

      // Serialized here, synchronously: a reply JSON can't hold throws before anything is sent.
      const reply = (out: WritePacket) =>
        pubsub.publish(replyChannel(channel), serializeReply(out, this.codec));

      dispatcher.dispatch(
        packet,
        () => new RedisContext(channel),
        reply,
        undefined,
        undefined,
        this.peer,
      );
    };

    const parse = (message: string, channel: string): { packet: unknown } | undefined => {
      try {
        return { packet: this.codec.decode(message) };
      } catch {
        this.logger.warn(
          `REDIS: dropped a message that is not ${codecLabel(this.codec)} on "${channel}"`,
        );

        return undefined;
      }
    };

    const control = `${CONTROL_PREFIX}${crypto.randomUUID()}`;

    try {
      // Kept through stopAccepting(): streams in flight while draining still get credit.
      // Refused (an ACL), streams go unpaced: never a reason not to listen.
      this.controlOff = await pubsub
        .subscribe(control, (message) => {
          const parsed = parse(message, control);

          if (parsed)
            dispatcher.dispatch(
              parsed.packet,
              () => ({}),
              () => {},
              undefined,
              undefined,
              this.peer,
            );
        })
        .then(
          (off) => {
            this.peer.controlAddress = control;

            return off;
          },
          (error: unknown) => {
            this.logger.debug?.(
              `REDIS: no control channel, streamed replies are not paced: ${(error as Error).message}`,
            );

            return undefined;
          },
        );

      if (this.options.wildcards) await this.listenByPattern(dispatcher, routes, parse, receive);
      else
        for (const route of routes)
          this.unsubscribes.push(
            await pubsub.subscribe(route, (message, channel) => {
              const parsed = parse(message, channel);

              if (parsed) receive(parsed.packet, channel);
            }),
          );
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private async listenByPattern(
    dispatcher: MessageDispatcher,
    routes: readonly string[],
    parse: (message: string, channel: string) => { packet: unknown } | undefined,
    receive: (packet: unknown, channel: string, duplicateExpected?: boolean) => void,
  ): Promise<void> {
    const o = this.options;
    const router = new RedisWildcardRouter(
      routes,
      (route) => dispatcher.hasMessageHandler?.(route) ?? false,
      o.maxWildcardChannelLength ?? DEFAULT_MAX_WILDCARD_CHANNEL_LENGTH,
    );
    const oversized = new Set<string>();
    let suppressed = false;

    const onMessage = (subscription: string, channel: string, message: string) => {
      // A pattern such as `*` also matches the servers' control channels: those are read
      // on their own subscription.
      if (channel.startsWith(CONTROL_PREFIX)) return;

      const parsed = parse(message, channel);

      if (!parsed) return;

      const decision = router.decide(subscription, channel, parsed.packet);

      if (decision.kind === 'refuse')
        this.logger.warn(`REDIS: dropped ${decision.reason} through "${subscription}"`);
      else if (decision.kind === 'dispatch')
        for (const packet of decision.packets) receive(packet, channel, decision.uncertain);
    };

    const subscriber = new RespPatternSubscriber(redisUrl(o), o.tls, onMessage, {
      maxBytes: o.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE,
      timeout: o.connectionTimeout ?? DEFAULT_CONNECT_TIMEOUT,
      onOversized: (channel, size) => {
        // Once per channel (a bounded set): a flood of them doesn't flood the log.
        if (oversized.has(channel) || suppressed) return;

        if (oversized.size >= MAX_OVERSIZED_WARNINGS) {
          suppressed = true;

          return this.logger.warn(
            `REDIS: messages over maxBufferSize skipped on more than ${MAX_OVERSIZED_WARNINGS} channels; no more warnings`,
          );
        }

        oversized.add(channel);
        this.logger.warn(
          `REDIS: skipped a message of ${size} bytes on "${channel}": over maxBufferSize`,
        );
      },
      onError: (error) => this.logger.warn(`REDIS: pattern subscriber: ${error.message}`),
    });

    this.patterns = subscriber;
    await subscriber.psubscribe(routes);
  }

  /** Unsubscribe: no new messages. Replies still publish on the open connection. */
  async stopAccepting(): Promise<void> {
    const offs = this.unsubscribes.splice(0);

    await Promise.all([
      ...offs.map((off) => off().catch(() => {})),
      this.patterns?.punsubscribe().catch(() => {}),
    ]);
  }

  async close(): Promise<void> {
    await this.stopAccepting();
    await this.controlOff?.().catch(() => {});
    this.controlOff = undefined;
    const patterns = this.patterns;

    this.patterns = undefined;
    await patterns?.close();
    const conn = this.connection;

    this.connection = undefined;
    await conn?.release();
  }
}
