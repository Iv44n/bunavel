import { RpcConnectionError } from '../../exceptions/client.errors';
import type {
  MqttPublishOptions,
  MqttTransportOptions,
} from '../../interfaces/mqtt-options.interface';
import type {
  ClientTransport,
  OutgoingEvent,
  OutgoingRequest,
  ReplyHandler,
} from '../../interfaces/transport.interface';
import {
  asError,
  endClient,
  firstConnect,
  isUnreachable,
  openMqtt,
  publishError,
  unsubscribeBounded,
  type MqttClient,
  type MqttPacket,
} from './mqtt-package';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import {
  clientReplyTopic,
  encodeNative,
  MQTT_DEFAULT_REPLY_PREFIX,
  nativeProtocolVersion,
  readMqtt,
  replyId,
} from './mqtt-native';
import { encodeRecord } from './mqtt-record';
import { ReplyTopics } from './mqtt-reply-topics';
import { assertPublishTopic, replyTopic, toReply } from './mqtt-wire';

/** A request, from send() until its last reply. */
interface Pending {
  handler: ReplyHandler;
  pattern: string;
  /** A reply packet arrived. */
  replied: boolean;
  /** Where its replies come. */
  replyTo: string;
  /** Written to the connection: a lost connection may have lost its reply. */
  sent: boolean;
  /** The reply topics it counts on, once it retained its own. */
  replies?: ReplyTopics;
}

interface Connection {
  client: MqttClient;
  replies: ReplyTopics;
}

/**
 * The MQTT transport's client: a request is published on its pattern's topic and its
 * replies (several for a stream) come on `<pattern>/reply` ('nest' wire) or on the client's
 * own topic, `<replyPrefix>/r/<id>` (native wire), matched by id; an event is a plain publish.
 * The reply topic is subscribed before the request is published.
 *
 * `mqtt` reconnects by itself and queues what is published meanwhile, publishing it after
 * the reconnect. A request already published when the connection dropped fails with
 * RpcConnectionError, since its reply may have been missed. A client whose first connection
 * fails rejects, and the next use tries again.
 */
export class MqttClientTransport implements ClientTransport {
  private conn: Connection | undefined;
  private connecting: Promise<Connection> | undefined;
  /** Bumped by close(), so a connect that finishes after it is thrown away. */
  private epoch = 0;
  private readonly pending = new Map<string, Pending>();
  /** Events handed to `mqtt` and not yet written (or acknowledged). */
  private readonly emits = new Set<{ reject(error: Error): void }>();
  /** The client of a first connection in progress. */
  private opening: MqttClient | undefined;

  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;
  /** Native wire: the topic every reply to this client comes on. */
  private readonly ownReplies: string;

  constructor(
    private readonly options: MqttTransportOptions = {},
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'MQTT');
    const prefix = options.replyPrefix ?? MQTT_DEFAULT_REPLY_PREFIX;
    this.ownReplies = clientReplyTopic(prefix, replyId());
  }

  private get native(): boolean {
    return this.wire.wire === 'native';
  }

  get connected(): boolean {
    return this.conn?.client.connected ?? false;
  }

  /** The `mqtt` client, once connected. */
  unwrap(): MqttClient {
    if (!this.conn) throw new Error('MQTT: not connected yet (call connect() first)');
    return this.conn.client;
  }

  /** Connect, or check the connection is up: rejects with RpcConnectionError during an outage. */
  async connect(): Promise<void> {
    const conn = await this.connection();
    if (!conn.client.connected)
      throw new RpcConnectionError('The MQTT connection is down; reconnecting');
  }

  send(packet: OutgoingRequest, handler: ReplyHandler): void {
    const replyTo = this.native ? this.ownReplies : replyTopic(packet.pattern);
    // Checked (and serialized) first: a bad topic or a BigInt throws now, connected or not.
    assertPublishTopic(packet.pattern);
    assertPublishTopic(replyTo);
    const { body, options } = this.encode(packet, replyTo);
    const entry: Pending = {
      handler,
      pattern: packet.pattern,
      replied: false,
      replyTo,
      sent: false,
    };
    this.pending.set(packet.id, entry);
    const fail = (error: unknown) => {
      if (this.pending.get(packet.id) !== entry) return;
      this.finish(packet.id, entry);
      handler.fail(publishError(error));
    };
    this.connection().then((conn) => {
      // Timed out or cancelled while connecting.
      if (this.pending.get(packet.id) !== entry) return;
      entry.replies = conn.replies;
      conn.replies.retain(replyTo).then(() => {
        if (this.pending.get(packet.id) !== entry) return;
        conn.client.publish(packet.pattern, body, options, (error) => {
          if (error) fail(error);
          else entry.sent = true;
        });
      }, fail);
    }, fail);
  }

  cancel(id: string): void {
    const entry = this.pending.get(id);
    if (entry) this.finish(id, entry);
  }

  /** A native request nothing answered: a server of the 'nest' wire answers elsewhere. */
  timeoutHint(id: string): string | undefined {
    const entry = this.pending.get(id);
    if (!this.native || !entry || entry.replied) return undefined;
    return `"${entry.pattern}" answered nothing on the native wire; a @nestjs/microservices server needs wire: 'nest'`;
  }

  /**
   * Publishes the event: resolves once it is written (QoS 0) or acknowledged (QoS 1, 2).
   * Made while disconnected, it waits for the reconnect; close() rejects it.
   */
  async emit(packet: OutgoingEvent): Promise<void> {
    assertPublishTopic(packet.pattern);
    const { body, options } = this.encode(packet);
    const { client } = await this.connection();
    await new Promise<void>((resolve, reject) => {
      // `mqtt` never calls back for what it queued once the client is ended.
      const pending = { reject: (error: Error) => reject(error) };
      this.emits.add(pending);
      client.publish(packet.pattern, body, options, (error) => {
        if (!this.emits.delete(pending)) return;
        if (error) reject(publishError(error));
        else resolve();
      });
    });
  }

  async close(): Promise<void> {
    this.epoch++;
    // A first connection still in progress is given up now, not at its connectTimeout.
    if (this.opening) void endClient(this.opening, true);
    const conn = this.conn ?? (await this.connecting?.catch(() => undefined));
    this.conn = undefined;
    this.connecting = undefined;
    this.failAll(new RpcConnectionError('Client closed'));
    if (!conn) return;
    const { client, replies } = conn;
    const topics = replies.takeAll();
    if (client.connected && topics.length > 0) await unsubscribeBounded(client, topics);
    // QoS 1 and 2 messages in flight get a moment to be acknowledged.
    await endClient(client, !client.connected);
  }

  /**
   * The packet as published: as it is on the 'nest' wire; on the native one in its envelope,
   * with the MQTT 5 properties over MQTT 5 (a request's `replyTo` as its Response Topic).
   */
  private encode(
    packet: OutgoingRequest | OutgoingEvent,
    replyTo?: string,
  ): { body: string | Buffer; options: MqttPublishOptions } {
    const { codec } = this.wire;
    if (!this.native)
      return encodeRecord({ ...packet }, 'data', this.options.userProperties, codec);
    const v5 = this.protocolVersion === 5;
    return encodeNative(packet, replyTo, codec, this.options.userProperties, v5);
  }

  /** The protocol version it connects with (see nativeProtocolVersion). */
  private get protocolVersion(): 3 | 4 | 5 {
    if (this.options.protocolVersion !== undefined) return this.options.protocolVersion;
    return this.native ? nativeProtocolVersion(this.wire.codec) : 4;
  }

  private finish(id: string, entry: Pending): void {
    this.pending.delete(id);
    // Only a request that retained its reply topic releases it.
    entry.replies?.release(entry.replyTo);
    entry.replies = undefined;
  }

  private onReply(payload: Buffer, message: MqttPacket): void {
    const read = readMqtt(this.wire, payload, message);
    // Not ours to read: its request, if it is one, times out.
    if (read.reading.kind === 'refused') return;
    const packet = toReply(read.value);
    // A refusal's error, read as JSON, names its request by Correlation Data.
    const raw = packet.id ?? read.correlationData?.toString();
    const id = raw === undefined ? undefined : String(raw);
    const entry = id === undefined ? undefined : this.pending.get(id);
    if (!entry) return;
    entry.replied = true;
    if (packet.isDisposed || packet.err) this.finish(id!, entry);
    entry.handler.packet(packet);
  }

  private failAll(error: Error): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) entry.handler.fail(error);
    const emits = [...this.emits];
    this.emits.clear();
    for (const emit of emits) emit.reject(error);
  }

  /** The connection dropped: fail the requests whose replies it may have lost. */
  private lost(): void {
    const error = new RpcConnectionError(
      'The MQTT connection was lost; the reply may have been missed',
    );
    for (const [id, entry] of this.pending) {
      if (!entry.sent) continue;
      this.finish(id, entry);
      entry.handler.fail(error);
    }
  }

  private connection(): Promise<Connection> {
    if (this.conn) return Promise.resolve(this.conn);
    return (this.connecting ??= this.open().finally(() => {
      this.connecting = undefined;
    }));
  }

  private async open(): Promise<Connection> {
    const epoch = this.epoch;
    let lastError: Error | undefined;
    // A broker that refuses a reconnect (CONNACK error) is retried, rather than given up on.
    const client = await openMqtt(this.options, {
      reconnectOnConnackError: true,
      protocolVersion: this.protocolVersion,
    });
    if (epoch !== this.epoch) {
      await endClient(client, true);
      throw new RpcConnectionError('Client closed');
    }
    client.on('error', (error) => {
      lastError = error;
      if (!isUnreachable(error) && this.conn?.client === client)
        console.error(`MQTT client error: ${error.message}`);
    });
    this.opening = client;
    try {
      await firstConnect(client, 1, () => lastError);
    } catch (error) {
      await endClient(client, true);
      throw new RpcConnectionError(
        epoch === this.epoch
          ? `Could not connect to MQTT: ${asError(error).message}`
          : 'Client closed',
        { cause: error },
      );
    } finally {
      if (this.opening === client) this.opening = undefined;
    }
    if (epoch !== this.epoch) {
      await endClient(client, true);
      throw new RpcConnectionError('Client closed');
    }
    const conn: Connection = {
      client,
      replies: new ReplyTopics(client, this.options.replyTopicIdleTimeout),
    };
    client.on('message', (_topic, payload, message) => this.onReply(payload, message));
    client.on('close', () => {
      if (this.conn !== conn) return;
      this.lost();
      // `mqtt` doesn't reconnect (reconnectPeriod 0): start over on the next use.
      if (this.options.reconnectPeriod === 0 || !client.reconnecting) {
        this.conn = undefined;
        conn.replies.takeAll();
        this.failAll(new RpcConnectionError('The MQTT connection closed'));
        void endClient(client, true);
      }
    });
    // Native: the client's own reply topic stays subscribed for as long as it is open (the
    // requests' retain() and release() never bring it to zero); close() unsubscribes it.
    if (this.native) conn.replies.retain(this.ownReplies).catch(() => {});
    this.conn = conn;
    return conn;
  }
}
