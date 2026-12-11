import { RpcConnectionError } from '../../exceptions/client.errors';
import type { TextCodec } from '../../interfaces/codec.interface';
import type { RedisTransportOptions } from '../../interfaces/microservice-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { ControlPacket, WritePacket } from '../../interfaces/packet.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import { textCodec } from '../../wire/codec-io';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { openRedis, type RedisConnection, type Resolve } from './redis-connection';
import { REPUBLISH_WINDOW, RedisRepublisher } from './redis-republish';
import { replyChannel } from './redis-server';

type Unsubscribe = () => Promise<void>;

/**
 * The Redis transport's client: publishes requests on the pattern's channel and listens on
 * `<pattern>.reply`. A reply channel is subscribed before the
 * first request on it is published (so the reply can't be missed) and stays subscribed
 * until close(). Replies are matched by id (a random UUID, since every client on the
 * channel sees every reply).
 *
 * A reconnect of the subscriber fails the requests already published: replies published
 * while it was away are lost (pub/sub is at most once), so they would only time out.
 * Requests made during the outage are queued by Bun and published after the reconnect
 * (failing them would make a retrying caller run them twice).
 *
 * The client and the servers reconnect independently, so a request published right after
 * a (re)connect may find no server subscribed yet. For a while after this client connects
 * (RedisRepublisher), a request PUBLISH counted no receiver for waits until a server may
 * listen, then is published again. On a single Redis the count is exact, so a server never
 * gets it twice; on a Redis Cluster (INFO) the count covers one node only, and nothing is
 * published again. A subscriber of the request channel that is not a server counts as a
 * receiver: the request is then not published again. Servers also drop a request id they
 * have seen on that channel lately. On a borrowed RedisModule connection this client
 * doesn't see the publisher's reconnects, so it publishes again only after its first connect.
 */
export class RedisClientTransport implements ClientTransport {
  private conn: RedisConnection | undefined;
  private connecting: Promise<RedisConnection> | undefined;
  /** Gives up the connect in progress: close() doesn't wait out Bun's reconnect attempts. */
  private abortConnect: AbortController | undefined;
  private readonly channels = new Map<string, Promise<Unsubscribe>>();
  private readonly routes = new Map<string, ReplyHandler>();
  /** Ids of requests Redis took (publish() resolved): the ones a reconnect may have cut off. */
  private readonly published = new Set<string>();
  /** Stops the subscriber's reconnect listener. */
  private offReconnect: (() => void) | undefined;

  private readonly republisher: RedisRepublisher;
  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;
  private readonly codec: TextCodec;

  constructor(
    private readonly options: RedisTransportOptions = {},
    private readonly resolve?: Resolve,
    wire: WireOptions<TextCodec> = {},
    /** @internal ms after a (re)connect within which requests are published again. */
    republishWindow = REPUBLISH_WINDOW,
  ) {
    this.wire = resolveWire(wire, 'REDIS');
    this.codec = textCodec(this.wire, 'REDIS');
    this.republisher = new RedisRepublisher(
      (pattern) => this.serverMayListen(pattern),
      republishWindow,
    );
  }

  /** Whether the Redis client is connected now. */
  get connected(): boolean {
    return this.conn?.client.connected ?? false;
  }

  /** Connect, or check the connection is up: rejects with RpcConnectionError if Redis isn't. */
  async connect(): Promise<void> {
    const conn = await this.connection();

    if (conn.client.connected) return;

    try {
      await conn.client.connect();
    } catch (error) {
      throw new RpcConnectionError(`Could not connect to Redis: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  send(packet: OutgoingRequest, handler: ReplyHandler): void {
    // Serialized first, as TCP encodes its frame: a BigInt or a cycle throws JSON's TypeError
    // now, not an RpcConnectionError once connected.
    const json = this.codec.encode(packet);

    this.routes.set(packet.id, handler);
    this.publishRequest(packet, json).catch((error: unknown) => {
      if (this.forget(packet.id))
        handler.fail(
          error instanceof RpcConnectionError
            ? error
            : new RpcConnectionError(`Could not publish: ${(error as Error).message}`, {
                cause: error,
              }),
        );
    });
  }

  cancel(id: string): void {
    this.forget(id);
  }

  /** A ControlPacket to the server's own channel, the address it named (best effort). */
  control(packet: ControlPacket, to: { address?: string }): void {
    const conn = this.conn;

    if (!conn || !to.address) return;

    try {
      conn.pubsub.publish(to.address, this.codec.encode(packet)).catch(() => {});
    } catch {}
  }

  async emit(packet: OutgoingEvent): Promise<void> {
    const json = this.codec.encode(packet);
    const conn = await this.connection();

    try {
      await conn.pubsub.publish(packet.pattern, json);
    } catch (error) {
      throw new RpcConnectionError(`Could not publish: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  async close(): Promise<void> {
    const conn = this.conn;

    this.conn = undefined;
    this.connecting = undefined;
    // A connect still in progress is given up (and released if it completes regardless).
    this.abortConnect?.abort();
    this.abortConnect = undefined;
    const subscriptions = [...this.channels.values()];

    this.channels.clear();
    this.republisher.close();
    this.failAll(new RpcConnectionError('Client closed'));

    if (!conn) return;

    // A borrowed connection stays open: leave its subscriber as it was.
    if (!conn.owned)
      await Promise.all(
        subscriptions.map((s) =>
          s
            .then(
              (off) => off(),
              () => {},
            )
            .catch(() => {}),
        ),
      );

    if (conn.owned) conn.client.onconnect = null;

    this.offReconnect?.();
    this.offReconnect = undefined;
    await conn.release();
  }

  /**
   * Publishes the request after this client's own subscriber is up (after a reconnect, its
   * reply channel is subscribed again before a server can answer). Received by no server
   * while RedisRepublisher is active, it waits for one and is published again.
   */
  private async publishRequest(packet: OutgoingRequest, json: string): Promise<void> {
    const conn = await this.connection();

    await this.listenForReplies(conn, packet.pattern);
    const alive = () => this.routes.has(packet.id);

    for (let again = false; ; again = true) {
      await conn.pubsub.ready?.();

      // Timed out, cancelled or closed meanwhile.
      if (!alive()) return;

      // Tracked once Redis took it, not before: one queued during an outage goes out after
      // the reconnect, and failing it then would make a retrying caller run it twice.
      const receivers = await conn.pubsub.publish(packet.pattern, json);

      if (!alive()) return;

      if (receivers > 0 || !this.republisher.active) {
        if (again && receivers > 0) this.republisher.delivered(packet.pattern);

        this.published.add(packet.id);

        return;
      }

      if (!(await this.republisher.wait(packet.pattern, alive))) return;
    }
  }

  /** PUBSUB: a subscriber of `pattern` by name, or pattern subscriptions that may match it. */
  private async serverMayListen(pattern: string): Promise<'yes' | 'maybe' | 'no'> {
    const client = this.conn?.client;

    if (!client) return 'no';

    const [, subscribers] = (await client.send('PUBSUB', ['NUMSUB', pattern])) as [string, number];

    if (Number(subscribers) > 0) return 'yes';

    return Number(await client.send('PUBSUB', ['NUMPAT'])) > 0 ? 'maybe' : 'no';
  }

  /** On a Redis Cluster PUBLISH counts one node's receivers: nothing is published again. */
  private async detectCluster(conn: RedisConnection): Promise<void> {
    try {
      const info = String(await conn.client.send('INFO', ['cluster']));

      this.republisher.clustered = /cluster_enabled:1/.test(info);
    } catch {
      this.republisher.clustered = true;
    }
  }

  private forget(id: string): boolean {
    this.published.delete(id);

    return this.routes.delete(id);
  }

  private listenForReplies(conn: RedisConnection, pattern: string): Promise<Unsubscribe> {
    const channel = replyChannel(pattern);
    let subscribed = this.channels.get(channel);

    if (!subscribed) {
      subscribed = conn.pubsub.subscribe(channel, (message) => this.onReply(message));
      // A failed SUBSCRIBE is retried by the next request.
      subscribed.catch(() => this.channels.delete(channel));
      this.channels.set(channel, subscribed);
    }

    return subscribed;
  }

  private onReply(message: string): void {
    let packet: WritePacket;

    try {
      packet = this.codec.decode(message) as WritePacket;
    } catch {
      return;
    }

    if (typeof packet !== 'object' || packet === null || typeof packet.id !== 'string') return;

    const handler = this.routes.get(packet.id);

    if (!handler) return;

    if (packet.isDisposed || packet.err) this.forget(packet.id);

    handler.packet(packet);
  }

  private failAll(error: Error): void {
    const handlers = [...this.routes.values()];

    this.routes.clear();
    this.published.clear();

    for (const handler of handlers) handler.fail(error);
  }

  /** After a reconnect: fail the requests Redis had taken; queued ones still go out. */
  private failPublished(error: Error): void {
    // Deleting the current item while iterating a Set is safe.
    for (const id of this.published) {
      const handler = this.routes.get(id);

      this.forget(id);
      handler?.fail(error);
    }
  }

  private connection(): Promise<RedisConnection> {
    if (this.conn) return Promise.resolve(this.conn);

    if (this.connecting) return this.connecting;

    const abort = (this.abortConnect = new AbortController());

    return (this.connecting = openRedis(
      this.options,
      this.resolve,
      'microservices:client',
      abort.signal,
    ).then(
      async (conn) => {
        await this.detectCluster(conn);

        if (abort.signal.aborted) {
          // close() was called while connecting.
          conn.release().catch(() => {});
          throw new RpcConnectionError('Client closed');
        }

        if (this.abortConnect === abort) this.abortConnect = undefined;

        this.conn = conn;
        this.republisher.connected();

        // Bun calls onconnect when it reconnects; it has no callback for the drop itself.
        if (conn.owned) conn.client.onconnect = () => this.republisher.connected();

        // Replies come on the subscriber: what was published while it was away is lost.
        this.offReconnect = conn.pubsub.onReconnect?.(() =>
          this.failPublished(
            new RpcConnectionError('The Redis connection was lost; the reply may have been missed'),
          ),
        );

        return conn;
      },
      (error: unknown) => {
        if (this.abortConnect === abort) {
          this.abortConnect = undefined;
          this.connecting = undefined;
        }

        if (abort.signal.aborted) throw new RpcConnectionError('Client closed');

        throw new RpcConnectionError(`Could not connect to Redis: ${(error as Error).message}`, {
          cause: error,
        });
      },
    ));
  }
}
