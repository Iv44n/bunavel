import type { TextCodec } from '../../../interfaces/codec.interface';
import { RpcConnectionError } from '../../../exceptions/client.errors';
import type { RedisTransportOptions } from '../../../interfaces/microservice-options.interface';
import type { ControlPacket, WritePacket } from '../../../interfaces/packet.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
  SendInfo,
} from '../../../interfaces/transport.interface';
import type { ResolvedWire } from '../../../wire/resolve-wire';
import type { WireOptions } from '../../../interfaces/wire-options.interface';
import { WireOptionsError } from '../../../wire/wire-options.error';
import { openRedis, type RedisConnection, type Resolve } from '../redis-connection';
import { checkRoute } from './streams-check';
import {
  compareIds,
  refuseCluster,
  replyChannelOf,
  STREAMS_VERSION,
  streamKey,
  streamsConfig,
  streamsWire,
  type StreamsConfig,
} from './streams-keys';

/**
 * The Redis transport's client with `streams`: a request or event is added to its pattern's
 * stream (capped near `maxLength` entries), and replies come on a pub/sub channel of this
 * client's own, subscribed once when it connects. A request carries its timeout, past which
 * (counted from when Redis added it) a server acks it without running it.
 */
export class RedisStreamsClientTransport implements ClientTransport {
  private readonly config: StreamsConfig;
  /** The native wire, and the (text) codec of entries and replies. */
  readonly wire: ResolvedWire & { codec: TextCodec };
  private readonly replyChannel: string;
  private conn: RedisConnection | undefined;
  private connecting: Promise<RedisConnection> | undefined;
  private unsubscribe: (() => Promise<void>) | undefined;
  private offReconnect: (() => void) | undefined;
  private readonly routes = new Map<string, ReplyHandler>();
  /** Requests Redis took (XADDed), with their stream and entry id. */
  private readonly added = new Map<string, { key: string; entry: string }>();
  /** Patterns checked to be read by one group (see checked()). */
  private readonly checks = new Map<string, Promise<void>>();

  constructor(
    private readonly options: RedisTransportOptions,
    private readonly resolve: Resolve | undefined,
    wire: WireOptions<TextCodec> = {},
  ) {
    this.wire = streamsWire(wire);

    if (options.wildcards)
      throw new WireOptionsError(
        "REDIS: `streams` and `wildcards` don't go together: wildcards are pub/sub globs",
      );

    this.config = streamsConfig(options.streams);
    this.replyChannel = replyChannelOf(this.config.prefix, crypto.randomUUID());
  }

  get connected(): boolean {
    return this.conn?.client.connected ?? false;
  }

  async connect(): Promise<void> {
    await this.connection();
  }

  send(packet: OutgoingRequest, handler: ReplyHandler, info: SendInfo = {}): void {
    // Encoded first: what the codec can't hold throws now, connected or not.
    const fields = this.fields('req', packet, {
      r: this.replyChannel,
      // A duration: the server measures it from the entry's id, on Redis's clock.
      ...(info.timeout ? { t: String(info.timeout) } : {}),
    });

    this.routes.set(packet.id, handler);
    const alive = () => this.routes.has(packet.id);

    // Tracked once Redis took it, not before: one queued during an outage goes out after the
    // reconnect, and failing it then would make a retrying caller run it twice.
    this.add(packet.pattern, fields, alive).then(
      (at) => at && alive() && this.added.set(packet.id, at),
      (error: unknown) => {
        if (this.forget(packet.id)) handler.fail(asConnectionError(error));
      },
    );
  }

  cancel(id: string): void {
    this.forget(id);
  }

  private forget(id: string): boolean {
    this.added.delete(id);

    return this.routes.delete(id);
  }

  /** A ControlPacket to the control channel its server named (best effort). */
  control(packet: ControlPacket, to: { address?: string }): void {
    const conn = this.conn;

    if (!conn || !to.address) return;

    try {
      conn.pubsub.publish(to.address, this.wire.codec.encode(packet)).catch(() => {});
    } catch {}
  }

  async emit(packet: OutgoingEvent): Promise<void> {
    const fields = this.fields('evt', packet, {});

    try {
      await this.add(packet.pattern, fields);
    } catch (error) {
      throw asConnectionError(error);
    }
  }

  async close(): Promise<void> {
    const conn = this.conn ?? (await this.connecting?.catch(() => undefined));

    this.conn = undefined;
    this.connecting = undefined;
    this.offReconnect?.();
    this.offReconnect = undefined;
    const handlers = [...this.routes.values()];

    this.routes.clear();
    this.added.clear();

    for (const handler of handlers) handler.fail(new RpcConnectionError('Client closed'));

    await this.unsubscribe?.().catch(() => {});
    this.unsubscribe = undefined;
    await conn?.release();
  }

  /** An entry's fields: the marker, the kind, the id and the encoded message, then `extra`. */
  private fields(
    kind: 'req' | 'evt',
    packet: OutgoingRequest | OutgoingEvent,
    extra: Record<string, string>,
  ): string[] {
    const { pattern, data, headers } = packet;
    const credit = 'credit' in packet ? packet.credit : undefined;
    const id = 'id' in packet ? packet.id : crypto.randomUUID();
    const message: Record<string, unknown> = { pattern, data };

    if (credit !== undefined) message.credit = credit;

    // The trace context and request id (see ReadPacket.headers).
    if (headers !== undefined) message.headers = headers;

    const d = this.wire.codec.encode(message);
    const out = ['v', STREAMS_VERSION, 'k', kind, 'id', id, 'd', d as string];

    for (const [field, value] of Object.entries(extra)) out.push(field, value);

    return out;
  }

  /** Adds an entry; a request's (`alive`: still waited for) after its checks, if still live. */
  private async add(
    pattern: string,
    fields: string[],
    alive?: () => boolean,
  ): Promise<{ key: string; entry: string } | undefined> {
    const conn = await this.connection();
    const key = streamKey(this.config.prefix, pattern);

    if (alive) {
      await this.checked(conn, pattern, key);
      // After a reconnect, the reply channel is subscribed again before a server can answer.
      await conn.pubsub.ready?.();

      // Timed out or cancelled meanwhile: added now, it would still run.
      if (!alive()) return undefined;
    }

    const entry = await conn.client.send('XADD', [
      key,
      'MAXLEN',
      '~',
      String(this.config.maxLength),
      '*',
      ...fields,
    ]);

    return { key, entry: String(entry) };
  }

  /**
   * Before the first request on a pattern: one group reads its stream. With none, nothing
   * would answer (named: a pub/sub server listening on the pattern); with several, the
   * request would run in each. Only a pattern that passed while a group read it is remembered.
   */
  private checked(conn: RedisConnection, pattern: string, key: string): Promise<void> {
    let check = this.checks.get(pattern);

    if (!check) {
      const checking = checkRoute(conn.client, pattern, key);

      check = checking.then(() => {});
      this.checks.set(pattern, check);
      // A pass made while no group reads isn't remembered: they may start reading.
      checking.then(
        (lasting) => lasting || this.checks.delete(pattern),
        () => this.checks.delete(pattern),
      );
    }

    return check;
  }

  private connection(): Promise<RedisConnection> {
    if (this.conn) return Promise.resolve(this.conn);

    return (this.connecting ??= this.open().finally(() => (this.connecting = undefined)));
  }

  private async open(): Promise<RedisConnection> {
    let conn: RedisConnection;

    try {
      conn = await openRedis(this.options, this.resolve, 'microservices:client');
    } catch (error) {
      throw asConnectionError(error);
    }

    try {
      await refuseCluster(conn.client);
      this.unsubscribe = await conn.pubsub.subscribe(this.replyChannel, (message) =>
        this.onReply(message),
      );
    } catch (error) {
      await conn.release();
      throw error;
    }

    this.conn = conn;
    // Replies come on the subscriber: those published while it was away are lost (see
    // failAdded()).
    this.offReconnect = conn.pubsub.onReconnect?.(() => void this.failAdded());

    return conn;
  }

  /**
   * The subscriber reconnected: a request a server was already given may have had its reply
   * published while it was away, so it fails now rather than wait out its timeout. One no
   * server has read yet still runs, and its reply comes on the subscriber, now back: it goes on
   * waiting (failing it would make a retrying caller run it twice), unless its entry is gone
   * (Redis restarted without persistence): then nothing would ever answer it.
   *
   * A request a server reads between ready() and the XINFO below is failed though its reply
   * would arrive: accepted (rare, and the caller only retries what may not have run).
   */
  private async failAdded(): Promise<void> {
    const error = new RpcConnectionError(
      'The Redis connection was lost; the reply may have been missed',
    );
    const byKey = new Map<string, Array<[string, string]>>();

    for (const [id, { key, entry }] of this.added) {
      const list = byKey.get(key) ?? [];

      list.push([id, entry]);
      byKey.set(key, list);
    }

    // Once subscribed again: a request spared now can't have its reply land before SUBSCRIBE.
    await this.conn?.pubsub.ready?.().catch(() => {});

    for (const [key, requests] of byKey) {
      const given = await this.lastGiven(key);

      for (const [id, entry] of requests) {
        const unread = given !== undefined && compareIds(entry, given) > 0;

        if (unread && (await this.exists(key, entry))) continue;

        const handler = this.routes.get(id);

        if (this.forget(id)) handler?.fail(error);
      }
    }
  }

  /** Whether entry `id` is still in `key` (false if that can't be told). */
  private async exists(key: string, id: string): Promise<boolean> {
    const found = await this.conn?.client.send('XRANGE', [key, id, id]).catch(() => []);

    return Array.isArray(found) && found.length > 0;
  }

  /** The furthest entry any group of `key` was given; undefined if that can't be told. */
  private async lastGiven(key: string): Promise<string | undefined> {
    try {
      const groups = (await this.conn?.client.send('XINFO', ['GROUPS', key])) as Array<
        Record<string, unknown>
      >;
      const ids = (groups ?? []).map((g) => String(g['last-delivered-id'] ?? '0-0'));

      return ids.reduce((a, b) => (compareIds(a, b) >= 0 ? a : b), '0-0');
    } catch {
      return undefined;
    }
  }

  private onReply(message: string): void {
    let packet: WritePacket;

    try {
      packet = this.wire.codec.decode(message) as WritePacket;
    } catch {
      return;
    }

    if (typeof packet !== 'object' || packet === null || typeof packet.id !== 'string') return;

    const handler = this.routes.get(packet.id);

    if (!handler) return;

    if (packet.isDisposed || packet.err) this.forget(packet.id);

    handler.packet(packet);
  }
}

const asConnectionError = (error: unknown): Error =>
  error instanceof RpcConnectionError || (error as Error)?.name === 'WireOptionsError'
    ? (error as Error)
    : new RpcConnectionError(`Could not publish: ${(error as Error)?.message ?? String(error)}`, {
        cause: error,
      });
