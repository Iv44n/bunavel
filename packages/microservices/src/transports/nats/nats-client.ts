import { RpcConnectionError } from '../../exceptions/client.errors';
import type { NatsTransportOptions } from '../../interfaces/nats-options.interface';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import type { ControlPacket } from '../../interfaces/packet.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import { DEFAULT_REQUEST_TIMEOUT } from '../../microservices.constants';
import {
  asError,
  loadNats,
  openNats,
  publishError,
  toNatsHeaders,
  type NatsConnection,
  type NatsHeaders,
  type NatsMsg,
  type NatsPackage,
} from './nats-connection';
import { EventFlushes } from './nats-flush';
import { DEFAULT_MAX_HELD, type Encoded, HeldQueue, type Pending } from './nats-held';
import { ownBytes } from '../../wire/codec-io';
import { markEnvelope, marksEnvelope } from '../../wire/wire-marker';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { markNats, markOf, readReply } from './nats-marker';
import { encodeOutgoing, toReply } from './nats-packets';

/**
 * The NATS transport's client: a request is published on
 * the pattern's subject with a reply subject of its own, and every reply packet (several
 * for a stream) comes back there; an event is a plain publish. Reply subjects are
 * `<inboxPrefix>.<random>.<request id>` under one wildcard subscription, rather than a
 * subscription per request. A request no server is subscribed to fails at once with
 * RpcConnectionError (the server's "no responders" answer).
 *
 * nats.js reconnects by itself, but drops what is published while it is disconnected. So
 * requests and events made then are held here, in order, and published after the reconnect
 * (failing them would make a retrying caller run them twice): at most `maxHeld`, an event
 * for at most `holdTimeout` ms. Requests published before the drop fail with
 * RpcConnectionError, since their replies may have been missed.
 */
export class NatsClientTransport implements ClientTransport {
  private nc: NatsConnection | undefined;
  private nats: NatsPackage | undefined;
  private connecting: Promise<NatsConnection> | undefined;
  private inbox = '';
  private up = false;
  /** Bumped by close(), so a connect that finishes after it is thrown away. */
  private epoch = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly held: HeldQueue;
  /** What an event waits for once published: the pacer, or with `confirm: true` a flush. */
  private readonly flushes: EventFlushes;
  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;

  constructor(
    private readonly options: NatsTransportOptions = {},
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'NATS');
    this.flushes = new EventFlushes(options.confirm === true);
    this.held = new HeldQueue(
      options.maxHeld ?? DEFAULT_MAX_HELD,
      options.holdTimeout ?? DEFAULT_REQUEST_TIMEOUT,
    );
  }

  /** Whether the NATS connection is up now. */
  get connected(): boolean {
    return this.up && this.nc !== undefined && !this.nc.isClosed();
  }

  /**
   * The nats.js connection, once connected. Reach it by making the transport yourself:
   * `createClient({ customClass: () => transport })`.
   */
  unwrap(): NatsConnection {
    if (!this.nc) throw new Error('NATS: not connected yet (call connect() first)');
    return this.nc;
  }

  /** Connect, or check the connection is up: rejects with RpcConnectionError during an outage. */
  async connect(): Promise<void> {
    await this.connection();
    if (!this.up) throw new RpcConnectionError('The NATS connection is down; reconnecting');
  }

  send(packet: OutgoingRequest, handler: ReplyHandler): void {
    // Serialized first: a BigInt or a cycle throws JSON's TypeError now, connected or not.
    const message = encodeOutgoing(packet, this.wire.codec, marksEnvelope(this.wire));
    const entry: Pending = { handler, id: packet.id, message, sent: false };
    this.pending.set(packet.id, entry);
    this.connection().then(
      (nc) => {
        // Timed out or cancelled while connecting.
        if (this.pending.get(packet.id) !== entry || entry.sent) return;
        if (this.up) return this.publish(nc, entry);
        try {
          this.held.request(entry);
        } catch (error) {
          this.pending.delete(packet.id);
          handler.fail(asError(error));
        }
      },
      (error: unknown) => {
        if (this.pending.get(packet.id) !== entry) return;
        this.pending.delete(packet.id);
        handler.fail(publishError(error));
      },
    );
  }

  cancel(id: string): void {
    const entry = this.pending.get(id);
    this.pending.delete(id);
    if (entry && !entry.sent) this.held.forget(entry);
  }

  /** A ControlPacket to the subject the server named (dropped while disconnected). */
  control(packet: ControlPacket, to: { address?: string }): void {
    const nc = this.nc;
    if (!to.address || !nc || !this.up) return;
    try {
      const headers = markNats(this.nats!, undefined, markOf(this.wire));
      const control = marksEnvelope(this.wire) ? markEnvelope(packet) : packet;
      nc.publish(to.address, ownBytes(this.wire.codec.encode(control)), { headers });
    } catch {}
  }

  /**
   * Publishes the event: resolves once it is handed to the connection, waiting for a flush
   * only once about 1 MiB went out since the last. With `confirm: true` it then flushes, and
   * resolves once the NATS server has it; events published together (a burst, or concurrent
   * callers) share one flush.
   */
  async emit(packet: OutgoingEvent): Promise<void> {
    const message = encodeOutgoing(packet, this.wire.codec, marksEnvelope(this.wire));
    const epoch = this.epoch;
    const nc = await this.connection();
    // close() ran while connecting: don't hold it for a reconnect that won't come.
    if (epoch !== this.epoch) throw new RpcConnectionError('Client closed');
    if (!this.up) {
      // Published by reconnected(), in order with held requests.
      return this.held.event(message);
    }
    try {
      nc.publish(message.pattern, message.body, { headers: this.headersOf(message) });
    } catch (error) {
      throw publishError(error);
    }
    return this.flushes.after(nc, message.body.length)?.catch((error: unknown) => {
      throw publishError(error);
    });
  }

  async close(): Promise<void> {
    this.epoch++;
    const nc = this.nc ?? (await this.connecting?.catch(() => undefined));
    this.nc = undefined;
    this.connecting = undefined;
    this.up = false;
    this.failAll(new RpcConnectionError('Client closed'));
    if (nc && !nc.isClosed()) await nc.close().catch(() => {});
  }

  private publish(nc: NatsConnection, entry: Pending): void {
    const { id, message } = entry;
    try {
      nc.publish(message.pattern, message.body, {
        reply: `${this.inbox}.${id}`,
        headers: this.headersOf(message),
      });
      entry.sent = true;
    } catch (error) {
      this.pending.delete(id);
      entry.handler.fail(publishError(error));
    }
  }

  /** The client's headers, then a NatsRecord's on top, then the native wire's marker. */
  private headersOf(message: Encoded): NatsHeaders | undefined {
    const headers = toNatsHeaders(this.nats!, message.headers, this.options.headers);
    return markNats(this.nats!, headers, markOf(this.wire));
  }

  private onReply(nc: NatsConnection, error: Error | null, msg: NatsMsg): void {
    if (error) return this.inboxFailed(nc, error);
    const id = msg.subject.slice(this.inbox.length + 1);
    const entry = this.pending.get(id);
    if (!entry) return;
    // The NATS server's "no responders" status (503) has no body: only an empty message can
    // be one (so other replies' headers aren't parsed for it).
    if (msg.data.length === 0) {
      this.pending.delete(id);
      return entry.handler.fail(
        new RpcConnectionError(
          `Empty response. There are no subscribers listening to that message ("${entry.message.pattern}")`,
        ),
      );
    }
    const read = readReply(this.wire, msg);
    if ('error' in read) {
      this.pending.delete(id);
      return entry.handler.fail(read.error);
    }
    const value = read.value;
    const packet = toReply(value);
    // A server sends the request's id back; a reply carrying another one isn't ours.
    if (packet.id !== undefined && packet.id !== id) return;
    if (packet.isDisposed || packet.err) this.pending.delete(id);
    entry.handler.packet(packet);
  }

  /**
   * The reply subscription was refused (no permission to subscribe to `<inboxPrefix>.>`):
   * fail what waits and drop the connection, so the next use connects and subscribes again.
   */
  private inboxFailed(nc: NatsConnection, error: Error): void {
    if (this.nc !== nc) return;
    this.nc = undefined;
    this.up = false;
    this.failAll(
      new RpcConnectionError(`NATS: could not subscribe to ${this.inbox}.*: ${error.message}`, {
        cause: error,
      }),
    );
    void nc.close().catch(() => {});
  }

  private failAll(error: Error): void {
    this.flushes.abort(error);
    const entries = [...this.pending.values()];
    this.pending.clear();
    this.held.rejectAll(error);
    for (const entry of entries) entry.handler.fail(error);
  }

  private connection(): Promise<NatsConnection> {
    if (this.nc) return Promise.resolve(this.nc);
    return (this.connecting ??= this.open().finally(() => {
      this.connecting = undefined;
    }));
  }

  private async open(): Promise<NatsConnection> {
    const epoch = this.epoch;
    const nats = (this.nats = await loadNats());
    let nc: NatsConnection;
    try {
      nc = await openNats(this.options);
    } catch (error) {
      throw new RpcConnectionError(`Could not connect to NATS: ${asError(error).message}`, {
        cause: error,
      });
    }
    if (epoch !== this.epoch) {
      await nc.close().catch(() => {});
      throw new RpcConnectionError('Client closed');
    }
    this.inbox = nats.createInbox(this.options.inboxPrefix);
    nc.subscribe(`${this.inbox}.*`, { callback: (error, msg) => this.onReply(nc, error, msg) });
    this.nc = nc;
    this.up = true;
    void this.watch(nc);
    return nc;
  }

  private async watch(nc: NatsConnection): Promise<void> {
    try {
      for await (const status of nc.status()) {
        if (this.nc !== nc) return;
        if (status.type === 'disconnect') this.up = false;
        else if (status.type === 'reconnect') this.reconnected(nc);
      }
    } catch {
      // The iterator ends with the connection either way.
    }
    // Closed for good (maxReconnectAttempts), not by close(): start over on the next use.
    if (this.nc === nc) {
      this.nc = undefined;
      this.up = false;
      this.failAll(new RpcConnectionError('The NATS connection closed'));
    }
  }

  /** Fail what went out before the drop, then publish what was held, in order. */
  private reconnected(nc: NatsConnection): void {
    this.up = true;
    const lost = new RpcConnectionError(
      'The NATS connection was lost; the reply may have been missed',
    );
    for (const [id, entry] of this.pending) {
      if (!entry.sent) continue;
      this.pending.delete(id);
      entry.handler.fail(lost);
    }
    const events: Array<{ resolve(): void; reject(error: Error): void }> = [];
    for (const item of this.held.take()) {
      if (item.kind === 'request') {
        if (this.pending.get(item.entry.id) === item.entry) this.publish(nc, item.entry);
        continue;
      }
      try {
        nc.publish(item.message.pattern, item.message.body, {
          headers: this.headersOf(item.message),
        });
        if (this.flushes.confirm) events.push(item);
        else item.resolve();
      } catch (error) {
        item.reject(publishError(error));
      }
    }
    if (events.length)
      nc.flush().then(
        () => events.forEach((e) => e.resolve()),
        (error: unknown) => events.forEach((e) => e.reject(publishError(error))),
      );
  }
}
