import type { TextCodec } from '../../../interfaces/codec.interface';
import type { RedisClient } from 'bun';
import { RedisContext } from '../../../context/redis.context';
import type { RedisTransportOptions } from '../../../interfaces/microservice-options.interface';
import type { WritePacket } from '../../../interfaces/packet.interface';
import type { MessageDispatcher, ServerTransport } from '../../../interfaces/transport.interface';
import type { ServerLogger } from '../../../server/microservice-server';
import { serializeReply } from '../../../server/reply-errors';
import { codecLabel } from '../../../wire/codec-io';
import type { ResolvedWire } from '../../../wire/resolve-wire';
import type { WireOptions } from '../../../interfaces/wire-options.interface';
import { WireOptionsError } from '../../../wire/wire-options.error';
import { openRedis, type RedisConnection, type Resolve } from '../redis-connection';
import { nativePeer } from '../../../server/stream-flows';
import { assertClaimTimings, RunningEntries, StreamsReclaimer } from './streams-reclaim';
import { StreamAcks } from './streams-acks';
import { ExpiredWarnings, isExpired, RedisClock } from './streams-clock';
import {
  controlChannelOf,
  fieldsOf,
  hasAckDel,
  isReplyChannel,
  refuseCluster,
  STREAMS_VERSION,
  streamKey,
  streamsConfig,
  streamsWire,
  type StreamsConfig,
} from './streams-keys';

/**
 * The Redis transport's server with `streams`: each pattern is a stream, read through
 * consumer group `group` (default `'bunavel'`) on a connection of its own, so each request
 * goes to one server of the group, and every group gets every event. An entry is acked once
 * its handlers and replies are done; a request older than its timeout (by its entry id, on
 * Redis's clock) is acked without running (its client stopped waiting); an event whose handler
 * failed is left pending, to be run again by the StreamsReclaimer (as is what a server that
 * died left), up to `maxDeliveries`. Replies are published on the request's reply channel.
 * Reads ask for at most `count` entries, fewer while handlers are in flight, so a busy server
 * reads less.
 */
export class RedisStreamsServerTransport implements ServerTransport {
  readonly name = 'REDIS';
  private readonly config: StreamsConfig;
  /** The native wire, and the (text) codec of entries and replies. */
  readonly wire: ResolvedWire & { codec: TextCodec };
  /** This server's consumer name in its groups. */
  private readonly consumer = `server-${crypto.randomUUID()}`;
  private connection: RedisConnection | undefined;
  private reader: RedisClient | undefined;
  private reading: Promise<void> | undefined;
  private stopped = false;
  private inFlight = 0;
  private wakeReader: (() => void) | undefined;
  /** Redis has XACKDEL (8.2+): acks delete handled entries. */
  private ackDel = false;
  /** Acks handled entries, in batches. */
  private readonly acks: StreamAcks;
  /** Where its clients send ControlPackets (its control channel), and the peer it makes. */
  private readonly control = { controlAddress: '' };
  private readonly peer = nativePeer(this.control);
  private unsubscribes: Array<() => Promise<void>> = [];
  /** Routes a request came over pub/sub on (logged once each). */
  private readonly pubsubWarned = new Set<string>();
  /** Entries its handlers are running: the reclaimer keeps them from being claimed. */
  private readonly running = new RunningEntries();
  /** Redis's clock, which requests' ages are measured on. */
  private readonly clock = new RedisClock(() => this.connection?.client);
  private readonly expired: ExpiredWarnings;
  /** Its periodic pass over pending entries: reclaim, dead-letter, idle consumers, lag. */
  reclaimer: StreamsReclaimer | undefined;

  constructor(
    private readonly options: RedisTransportOptions,
    private readonly logger: ServerLogger,
    private readonly resolve: Resolve | undefined,
    wire: WireOptions<TextCodec> = {},
  ) {
    this.wire = streamsWire(wire);
    if (options.wildcards)
      throw new WireOptionsError(
        "REDIS: `streams` and `wildcards` don't go together: wildcards are pub/sub globs",
      );
    this.config = assertClaimTimings(streamsConfig(options.streams));
    this.expired = new ExpiredWarnings(logger);
    this.acks = new StreamAcks(
      () => this.connection?.client,
      this.config.group,
      () => this.ackDel,
    );
  }

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    this.stopped = false;
    const conn = (this.connection = await openRedis(
      this.options,
      this.resolve,
      'microservices:server',
    ));
    await refuseCluster(conn.client);
    this.ackDel = await hasAckDel(conn.client);
    // TIME refused (an ACL): ages are measured on this process's clock instead.
    await this.clock.sync().catch(() => {});
    const keys = routes.map((route) => streamKey(this.config.prefix, route));
    // At the stream's end: a new group doesn't run what came before it.
    for (const key of keys)
      await conn.client
        .send('XGROUP', ['CREATE', key, this.config.group, '$', 'MKSTREAM'])
        .catch((error: unknown) => {
          if (!String((error as Error)?.message).startsWith('BUSYGROUP')) throw error;
        });
    if (keys.length === 0) return;
    await this.subscribe(dispatcher, routes);
    // Blocking reads on a connection of their own: on the shared, auto-pipelined client they
    // would hold up every command queued behind them.
    this.reader = await conn.client.duplicate();
    this.reading = this.readLoop(dispatcher, routes, keys);
    this.reclaimer = new StreamsReclaimer(
      () => this.connection?.client,
      this.config,
      this.consumer,
      routes.map((route, i) => ({ key: keys[i]!, route })),
      this.logger,
      (route, key, id, fields) => this.handle(dispatcher, route, key, id, fields),
      this.ackDel,
      undefined,
      this.running,
    );
    this.reclaimer.start();
  }

  /** Stop reading: what was read still runs, acks and replies (the connection stays). */
  async stopAccepting(): Promise<void> {
    this.stopped = true;
    await this.reclaimer?.stop();
    this.wakeReader?.();
    // Ends a blocked read at once; entries it would have brought stay in the stream.
    this.reader?.close();
    this.reader = undefined;
    await this.reading;
  }

  /**
   * Its control channel (kept through stopAccepting(): streams in flight still get credit),
   * and each route's pub/sub channel, only to tell a client of the pub/sub transport that
   * nobody answers it here.
   */
  private async subscribe(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    const pubsub = this.connection!.pubsub;
    const channel = controlChannelOf(this.config.prefix, this.consumer);
    try {
      this.unsubscribes.push(
        await pubsub.subscribe(channel, (message) => {
          try {
            const control = this.wire.codec.decode(message);
            dispatcher.dispatch(
              control,
              () => ({}),
              () => {},
              undefined,
              undefined,
              this.peer,
            );
          } catch {}
        }),
      );
      this.control.controlAddress = channel;
    } catch (error) {
      // Refused (an ACL): streams go unpaced.
      this.logger.debug?.(
        `REDIS: no control channel, streamed replies are not paced: ${String(error)}`,
      );
    }
    for (const route of routes)
      this.unsubscribes.push(
        await pubsub.subscribe(route, () => {
          if (this.pubsubWarned.has(route)) return;
          this.pubsubWarned.add(route);
          this.logger.warn(
            `REDIS: a request on "${route}" came over pub/sub, which this server doesn't read (it reads streams): give its client \`streams\` and wire: 'native', or run a server without \`streams\` for it`,
          );
        }),
      );
  }

  async close(): Promise<void> {
    await this.stopAccepting();
    for (const off of this.unsubscribes.splice(0)) await off().catch(() => {});
    this.control.controlAddress = '';
    const conn = this.connection;
    this.connection = undefined;
    await conn?.release();
  }

  private async readLoop(
    dispatcher: MessageDispatcher,
    routes: readonly string[],
    keys: string[],
  ): Promise<void> {
    const { group, block, count } = this.config;
    while (!this.stopped) {
      // Room for more handlers, or wait for some to finish (claimed entries count too).
      while (!this.stopped && this.inFlight >= count)
        await new Promise<void>((r) => (this.wakeReader = r));
      const reader = this.reader;
      if (this.stopped || !reader) return;
      let result: unknown;
      try {
        result = await reader.send('XREADGROUP', [
          'GROUP',
          group,
          this.consumer,
          'COUNT',
          // At least 1: Redis reads a COUNT of 0 or less as no limit.
          String(Math.max(1, count - this.inFlight)),
          'BLOCK',
          String(block),
          'STREAMS',
          ...keys,
          ...keys.map(() => '>'),
        ]);
      } catch (error) {
        if (this.stopped) return;
        this.logger.error('REDIS: reading the streams failed; reading again', error);
        await Bun.sleep(block);
        continue;
      }
      if (!result || typeof result !== 'object') continue;
      for (const [key, entries] of Object.entries(result as Record<string, unknown>)) {
        const route = routes[keys.indexOf(key)];
        if (route === undefined || !Array.isArray(entries)) continue;
        for (const entry of entries as Array<[string, unknown]>)
          this.handle(dispatcher, route, key, entry[0], fieldsOf(entry[1]));
      }
    }
  }

  private handle(
    dispatcher: MessageDispatcher,
    route: string,
    key: string,
    entryId: string,
    fields: Record<string, string>,
  ): void {
    const ack = () => this.acks.ack(key, entryId);
    const drop = (why: string) => {
      this.logger.warn(`REDIS: dropped entry ${entryId} of "${key}": ${why}`);
      void ack()?.catch(() => {});
    };
    if (fields.v !== STREAMS_VERSION)
      return drop(`native wire version ${fields.v}; this side speaks version ${STREAMS_VERSION}`);
    const request = fields.k === 'req';
    if (request && isExpired(fields, entryId, this.clock)) {
      // Its client stopped waiting: not run.
      this.expired.skip(route, fields.id);
      void ack()?.catch(() => {});
      return;
    }
    let envelope: { pattern?: unknown; data?: unknown; credit?: unknown };
    try {
      envelope = this.wire.codec.decode(fields.d ?? '') as typeof envelope;
    } catch {
      return drop(`not ${codecLabel(this.wire.codec)}`);
    }
    if (typeof envelope !== 'object' || envelope === null) return drop('not a message');
    if (request && !isReplyChannel(this.config.prefix, fields.r))
      return drop(`its reply channel isn't under "${this.config.prefix}:r:"`);
    const replyTo = fields.r!;
    const pattern = envelope.pattern ?? route;
    const packet = request
      ? typeof envelope.credit === 'number'
        ? { pattern, data: envelope.data, id: fields.id, credit: envelope.credit }
        : { pattern, data: envelope.data, id: fields.id }
      : { pattern, data: envelope.data };
    const reply = request
      ? (out: WritePacket) =>
          this.connection!.pubsub.publish(replyTo, serializeReply(out, this.wire.codec) as string)
      : () => {};
    this.inFlight++;
    this.running.add(key, entryId);
    dispatcher.dispatch(
      packet,
      () => new RedisContext(route),
      reply,
      ({ failed }) => {
        this.inFlight--;
        this.running.delete(key, entryId);
        this.wakeReader?.();
        this.wakeReader = undefined;
        // A failed event stays pending (for reclaiming); everything else is done.
        if (!request && failed) return;
        void ack()?.catch((error: unknown) =>
          this.logger.error(`REDIS: could not ack entry ${entryId} of "${key}"`, error),
        );
      },
      undefined,
      this.peer,
    );
  }
}
