import { NatsContext } from '../../context/nats.context';
import type { NatsTransportOptions } from '../../interfaces/nats-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { WritePacket } from '../../interfaces/packet.interface';
import type {
  MessageDispatcher,
  ReplyFn,
  ServerTransport,
} from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import {
  ReplyClosedError,
  ReplySerializationError,
  serializeReply,
} from '../../server/reply-errors';
import { isNestReply, matchSubject, toRequest } from './nats-packets';
import {
  asError,
  loadNats,
  openNats,
  toNatsHeaders,
  type NatsConnection,
  type NatsMsg,
  type NatsPackage,
  type NatsSubscription,
} from './nats-connection';
import { codecLabel, decodeBytes, ownBytes } from '../../wire/codec-io';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { jsonCodec } from '../../wire/json-codec';
import { readEnvelope, type Readable } from '../../wire/wire-marker';
import { nativePeer } from '../../server/stream-flows';
import { FlushPacer } from './nats-flush';
import { markNats, natsReading } from './nats-marker';
import { NatsRecord } from './nats-record';

const noReply: ReplyFn = () => {};

/**
 * The NATS transport's server: subscribes to each pattern as a subject (in the `queue` group,
 * if given; wildcards work) and answers a request on the reply subject it names, one JSON
 * packet per NATS message. A message without a reply subject is an event; a reply that strays
 * onto a handler's subject is skipped.
 *
 * nats.js buffers what is published without limit, so once about 1 MiB of replies went out
 * since the last flush, the next reply waits for a flush (shared by every reply): a streamed
 * reply then goes at the pace of the connection. It reconnects forever unless
 * `maxReconnectAttempts` says otherwise: a server that gave up would stay up, deaf.
 */
export class NatsServerTransport implements ServerTransport {
  readonly name = 'NATS';
  /** Messages routed here before the subscriptions drained are handled, not refused. */
  readonly deliversUntilStopped = true;
  private nc: NatsConnection | undefined;
  private nats: NatsPackage | undefined;
  private subscriptions: NatsSubscription[] = [];
  private routes = new Set<string>();
  private closing = false;
  private readonly pacer = new FlushPacer();
  /**
   * Where clients pacing a streamed reply send their ControlPackets: a subject of this
   * server's own (every member of a queue group has one), told to them in `flow`.
   */
  private peer = { controlAddress: '' };
  private nativePeer: object = nativePeer(this.peer);

  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;

  constructor(
    private readonly options: NatsTransportOptions,
    private readonly logger: ServerLogger,
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'NATS');
  }

  /** The nats.js connection, once listening: `(app.transport as NatsServerTransport).unwrap()`. */
  unwrap(): NatsConnection {
    if (!this.nc) throw new Error('NATS: not listening yet (call listen() first)');

    return this.nc;
  }

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    this.nats = await loadNats();
    const nc = (this.nc = await openNats({
      ...this.options,
      maxReconnectAttempts: this.options.maxReconnectAttempts ?? -1,
    }));

    void this.watch(nc);
    this.routes = new Set(routes);
    this.peer = {
      controlAddress: `${this.options.inboxPrefix ?? '_INBOX'}.${crypto.randomUUID()}.control`,
    };
    this.nativePeer = nativePeer(this.peer);

    try {
      for (const route of routes)
        this.subscriptions.push(
          nc.subscribe(route, {
            queue: this.options.queue,
            callback: (error, msg) => this.onMessage(dispatcher, route, error, msg),
          }),
        );

      // Kept through stopAccepting(): streams in flight while draining still get credit.
      // close() drains the connection, this subscription with it.
      nc.subscribe(this.peer.controlAddress, {
        callback: (error, msg) => {
          if (error) {
            // Refused (the server may not subscribe there): its streams go unpaced.
            this.peer.controlAddress = '';

            return this.logger.debug?.(
              `NATS: no control subject, streamed replies are not paced: ${error.message}`,
            );
          }

          const reading = natsReading(this.wire, msg);

          if (reading.kind === 'refused') return;

          try {
            const control = decodeBytes(reading.codec, msg.data);
            const peer = this.peerOf(readEnvelope(this.wire, reading, control));

            dispatcher.dispatch(control, () => ({}), noReply, undefined, undefined, peer);
          } catch {}
        },
      });
      // Subscribed on the server before listen() resolves, so no message sent after is missed.
      await nc.flush();
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  /**
   * Drain the subscriptions: what the NATS server routed here before it took the UNSUB is
   * still delivered (and handled), so a queue group member can leave without losing any.
   */
  async stopAccepting(): Promise<void> {
    const subs = this.subscriptions.splice(0);

    await Promise.allSettled(subs.map((sub) => sub.drain()));
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.stopAccepting();
    const nc = this.nc;

    this.nc = undefined;

    if (!nc || nc.isClosed()) return;

    // drain() sends what is still buffered (replies too) before closing.
    await nc.drain().catch(() => nc.close().catch(() => {}));
  }

  private onMessage(
    dispatcher: MessageDispatcher,
    route: string,
    error: Error | null,
    msg: NatsMsg,
  ): void {
    if (error) return this.logger.error(`NATS: the subscription to "${route}" failed`, error);

    const reading = natsReading(this.wire, msg);

    if (reading.kind === 'refused') return this.refuse(msg, reading.reason);

    let value: unknown;

    try {
      value = decodeBytes(reading.codec, msg.data);
    } catch {
      return this.logger.warn(
        `NATS: dropped a message that is not ${codecLabel(reading.codec)} on "${msg.subject}"`,
      );
    }

    const read = readEnvelope(this.wire, reading, value);

    // A reply packet published on a subject a handler listens to.
    if (isNestReply(value)) return;

    let packet = toRequest(value, route);

    if (packet.id !== undefined && this.options.queue === undefined) {
      const answers = (r: string) => dispatcher.hasMessageHandler?.(r) ?? true;

      // NATS delivers to every matching subscription (one per queue group). A subject that
      // has a message handler of its own is answered by it alone, not again by a wildcard.
      if (route !== msg.subject && this.routes.has(msg.subject) && answers(msg.subject)) return;

      // An event handler gets a request another subscription's message handler answers as
      // an event.
      if (
        !answers(route) &&
        [...this.routes].some((r) => r !== route && answers(r) && matchSubject(r, msg.subject))
      )
        packet = { pattern: packet.pattern, data: packet.data, headers: packet.headers };
    }

    const reply =
      msg.reply && packet.id !== undefined
        ? (out: WritePacket) => this.respond(msg, out, read)
        : noReply;

    dispatcher.dispatch(
      packet,
      (pattern) => new NatsContext(msg.subject, () => msg.headers, pattern),
      reply,
      undefined,
      undefined,
      this.peerOf(read),
    );
  }

  /** Native clients have a peer of their own: they always pace. */
  private peerOf(reading: Readable): object {
    return reading.kind === 'native' ? this.nativePeer : this.peer;
  }

  /**
   * A message this side can't read (another wire version or codec): logged, and a request
   * answered in the 'nest' format (JSON, no marker), which every client reads.
   */
  private refuse(msg: NatsMsg, reason: string): void {
    this.logger.warn(`${reason}: dropped a message on "${msg.subject}"`);

    if (!msg.reply) return;

    try {
      msg.respond(jsonCodec.encode({ err: reason, status: 'error', isDisposed: true }));
    } catch {}
  }

  /**
   * Sends one reply, read back as its request was (a request of the 'nest' wire is answered
   * in it); returns a flush to wait for once enough went out since the last.
   */
  private respond(msg: NatsMsg, out: WritePacket, reading: Readable): Promise<void> | undefined {
    const record = out.response instanceof NatsRecord ? out.response : undefined;
    // Serialized here, synchronously: a reply JSON can't hold throws before anything is sent.
    // Bytes are copied: nats.js keeps them until it flushes.
    const body = ownBytes(
      serializeReply(record ? { ...out, response: record.data } : out, reading.codec),
    );
    const own = record && this.nats ? toNatsHeaders(this.nats, record.headers) : undefined;
    // JSON needs no marker on a reply: a client of either wire reads it.
    const marked =
      reading.kind === 'native' && reading.codec !== jsonCodec ? reading.codec : undefined;
    const headers = this.nats ? markNats(this.nats, own, marked) : own;
    const nc = this.nc;

    if (!nc || nc.isClosed()) throw new ReplyClosedError();

    try {
      msg.respond(body, headers ? { headers } : undefined);
    } catch (error) {
      if (nc.isClosed()) throw new ReplyClosedError();

      // Over the server's max_payload, most likely: answer with an error instead.
      throw new ReplySerializationError(asError(error));
    }

    return this.pacer.sent(nc, body.length)?.catch(() => {
      // Disconnected or closed: what was buffered is lost.
      throw new ReplyClosedError();
    });
  }

  private async watch(nc: NatsConnection): Promise<void> {
    try {
      for await (const status of nc.status()) {
        if (status.type === 'disconnect')
          this.logger.warn(`NATS: lost the connection to ${status.server ?? 'the server'}`);
        else if (status.type === 'reconnect')
          this.logger.warn(`NATS: reconnected to ${status.server ?? 'the server'}`);
        else if (status.type === 'error')
          this.logger.error('NATS: the server reported an error', status.error);
      }
    } catch (error) {
      this.logger.error('NATS: status updates failed', error);
    }

    if (!this.closing && this.nc === nc)
      this.logger.error(
        'NATS: the connection closed for good (see maxReconnectAttempts); no more messages will arrive',
      );
  }
}
