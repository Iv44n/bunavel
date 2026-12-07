import { NatsContext } from '../../context/nats.context';
import type { NatsTransportOptions } from '../../interfaces/nats-options.interface';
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
import { NatsRecord } from './nats-record';

const noReply: ReplyFn = () => {};
/** Characters of replies written between two flushes, beyond which replies wait for one. */
const FLUSH_EVERY = 1024 * 1024;

/**
 * The NATS transport's server, as Nest's ServerNats: subscribes to each pattern as a subject
 * (in the `queue` group, if given; wildcards work) and answers a request on the reply
 * subject it names, one JSON packet per NATS message. A message without a reply subject is
 * an event; a reply that strays onto a handler's subject is skipped.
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
  private unflushed = 0;
  private flushing: Promise<void> | undefined;

  constructor(
    private readonly options: NatsTransportOptions,
    private readonly logger: ServerLogger,
  ) {}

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
    try {
      for (const route of routes)
        this.subscriptions.push(
          nc.subscribe(route, {
            queue: this.options.queue,
            callback: (error, msg) => this.onMessage(dispatcher, route, error, msg),
          }),
        );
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
    let value: unknown;
    try {
      value = JSON.parse(msg.string());
    } catch {
      return this.logger.warn(`NATS: dropped a message that is not JSON on "${msg.subject}"`);
    }
    // A reply of a Nest server published on a subject a handler listens to.
    if (isNestReply(value)) return;
    let packet = toRequest(value, route);
    if (packet.id !== undefined && this.options.queue === undefined) {
      const answers = (r: string) => dispatcher.hasMessageHandler?.(r) ?? true;
      // NATS delivers to every matching subscription (one per queue group). A subject that
      // has a message handler of its own is answered by it alone, not again by a wildcard.
      if (route !== msg.subject && this.routes.has(msg.subject) && answers(msg.subject)) return;
      // An event handler gets a request another subscription's message handler answers as
      // an event (Nest's isAnsweredByMessageHandler).
      if (
        !answers(route) &&
        [...this.routes].some((r) => r !== route && answers(r) && matchSubject(r, msg.subject))
      )
        packet = { pattern: packet.pattern, data: packet.data };
    }
    const reply =
      msg.reply && packet.id !== undefined ? (out: WritePacket) => this.respond(msg, out) : noReply;
    dispatcher.dispatch(
      packet,
      (pattern) => new NatsContext(msg.subject, msg.headers, pattern),
      reply,
    );
  }

  /** Sends one reply; returns a flush to wait for once enough went out since the last. */
  private respond(msg: NatsMsg, out: WritePacket): Promise<void> | undefined {
    const record = out.response instanceof NatsRecord ? out.response : undefined;
    // Serialized here, synchronously: a reply JSON can't hold throws before anything is sent.
    const body = serializeReply(record ? { ...out, response: record.data } : out);
    const headers = record && this.nats ? toNatsHeaders(this.nats, record.headers) : undefined;
    const nc = this.nc;
    if (!nc || nc.isClosed()) throw new ReplyClosedError();
    try {
      msg.respond(body, headers ? { headers } : undefined);
    } catch (error) {
      if (nc.isClosed()) throw new ReplyClosedError();
      // Over the server's max_payload, most likely: answer with an error instead.
      throw new ReplySerializationError(asError(error));
    }
    this.unflushed += body.length;
    if (this.flushing) return this.flushing;
    if (this.unflushed < FLUSH_EVERY) return undefined;
    this.unflushed = 0;
    return (this.flushing = nc
      .flush()
      .catch(() => {
        // Disconnected or closed: what was buffered is lost.
        throw new ReplyClosedError();
      })
      .finally(() => {
        this.flushing = undefined;
      }));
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
