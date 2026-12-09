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
  private readonly routes = new Map<string, ReplyHandler>();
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
    this.add(packet.pattern, fields, () => this.routes.has(packet.id)).catch((error: unknown) => {
      if (this.routes.delete(packet.id)) handler.fail(asConnectionError(error));
    });
  }

  cancel(id: string): void {
    this.routes.delete(id);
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
    const handlers = [...this.routes.values()];
    this.routes.clear();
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
    const { pattern, data } = packet;
    const credit = 'credit' in packet ? packet.credit : undefined;
    const id = 'id' in packet ? packet.id : crypto.randomUUID();
    const d = this.wire.codec.encode(
      credit === undefined ? { pattern, data } : { pattern, data, credit },
    );
    const out = ['v', STREAMS_VERSION, 'k', kind, 'id', id, 'd', d as string];
    for (const [field, value] of Object.entries(extra)) out.push(field, value);
    return out;
  }

  /** Adds an entry; a request's (`alive`: still waited for) after its checks, if still live. */
  private async add(pattern: string, fields: string[], alive?: () => boolean): Promise<void> {
    const conn = await this.connection();
    const key = streamKey(this.config.prefix, pattern);
    if (alive) {
      await this.checked(conn, pattern, key);
      // After a reconnect, the reply channel is subscribed again before a server can answer.
      await conn.pubsub.ready?.();
      // Timed out or cancelled meanwhile: added now, it would still run.
      if (!alive()) return;
    }
    await conn.client.send('XADD', [
      key,
      'MAXLEN',
      '~',
      String(this.config.maxLength),
      '*',
      ...fields,
    ]);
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
    return conn;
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
    if (packet.isDisposed || packet.err) this.routes.delete(packet.id);
    handler.packet(packet);
  }
}

const asConnectionError = (error: unknown): Error =>
  error instanceof RpcConnectionError || (error as Error)?.name === 'WireOptionsError'
    ? (error as Error)
    : new RpcConnectionError(`Could not publish: ${(error as Error)?.message ?? String(error)}`, {
        cause: error,
      });
