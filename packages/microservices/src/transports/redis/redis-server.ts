import { RedisContext } from '../../context/redis.context';
import type { RedisTransportOptions } from '../../interfaces/microservice-options.interface';
import type { WritePacket } from '../../interfaces/packet.interface';
import type { MessageDispatcher, ServerTransport } from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import { serializeReply } from '../../server/reply-errors';
import { RecentRequests } from './recent-requests';
import { openRedis, type RedisConnection, type Resolve } from './redis-connection';

/** The channel the Redis transport replies on. */
export const replyChannel = (channel: string): string => `${channel}.reply`;

/**
 * The Redis transport's server, on Bun's Redis client through RedisPubSub: subscribes to each
 * pattern's channel and publishes replies on `<channel>.reply` (one JSON packet per message).
 * Delivery is Redis pub/sub's: at most once, to every server subscribed. A request id seen
 * again on the same channel within about 10 to 30 s (a client publishing it again: see
 * RedisClientTransport and RecentRequests) is dropped, with a warning.
 */
export class RedisServerTransport implements ServerTransport {
  readonly name = 'REDIS';
  private connection: RedisConnection | undefined;
  private unsubscribes: Array<() => Promise<void>> = [];
  private readonly recent = new RecentRequests();
  /**
   * Where clients pacing a streamed reply send their ControlPackets: a channel of this
   * server's own, told to them in `flow` (request channels are shared by every server).
   */
  private peer = { controlAddress: '' };
  private controlOff: (() => Promise<void>) | undefined;

  constructor(
    private readonly options: RedisTransportOptions,
    private readonly logger: ServerLogger,
    private readonly resolve?: Resolve,
  ) {}

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    const conn = (this.connection = await openRedis(
      this.options,
      this.resolve,
      'microservices:server',
    ));
    const pubsub = conn.pubsub;
    const onMessage = (message: string, channel: string) => {
      let packet: unknown;
      try {
        packet = JSON.parse(message);
      } catch {
        return this.logger.warn(`REDIS: dropped a message that is not JSON on "${channel}"`);
      }
      const id = (packet as { id?: unknown } | null)?.id;
      if (this.recent.repeated(channel, id))
        return this.logger.warn(
          `REDIS: dropped a request on "${channel}" whose id (${String(id)}) came moments ago: a duplicate`,
        );
      // Serialized here, synchronously: a reply JSON can't hold throws before anything is sent.
      const reply = (out: WritePacket) =>
        pubsub.publish(replyChannel(channel), serializeReply(out));
      dispatcher.dispatch(
        packet,
        () => new RedisContext(channel),
        reply,
        undefined,
        undefined,
        this.peer,
      );
    };
    const control = `bunavel.control.${crypto.randomUUID()}`;
    try {
      // Kept through stopAccepting(): streams in flight while draining still get credit.
      // Refused (an ACL), streams go unpaced: never a reason not to listen.
      this.controlOff = await pubsub
        .subscribe(control, (message) => {
          try {
            const packet: unknown = JSON.parse(message);
            dispatcher.dispatch(
              packet,
              () => ({}),
              () => {},
              undefined,
              undefined,
              this.peer,
            );
          } catch {}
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
      for (const route of routes) this.unsubscribes.push(await pubsub.subscribe(route, onMessage));
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  /** Unsubscribe: no new messages. Replies still publish on the open connection. */
  async stopAccepting(): Promise<void> {
    const offs = this.unsubscribes.splice(0);
    await Promise.all(offs.map((off) => off().catch(() => {})));
  }

  async close(): Promise<void> {
    await this.stopAccepting();
    await this.controlOff?.().catch(() => {});
    this.controlOff = undefined;
    const conn = this.connection;
    this.connection = undefined;
    await conn?.release();
  }
}
