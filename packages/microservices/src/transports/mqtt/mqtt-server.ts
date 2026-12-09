import { MqttContext } from '../../context/mqtt.context';
import type { MqttQoS, MqttTransportOptions } from '../../interfaces/mqtt-options.interface';
import type { WritePacket } from '../../interfaces/packet.interface';
import type {
  MessageDispatcher,
  ReplyFn,
  ServerTransport,
} from '../../interfaces/transport.interface';
import type { ServerLogger } from '../../server/microservice-server';
import { ReplyClosedError, ReplySerializationError } from '../../server/reply-errors';
import {
  asError,
  endClient,
  firstConnect,
  isUnreachable,
  openMqtt,
  unsubscribeBounded,
  type MqttClient,
  type MqttPacket,
} from './mqtt-package';
import type { WireOptions } from '../../interfaces/wire-options.interface';
import { resolveWire, type ResolvedWire } from '../../wire/resolve-wire';
import { jsonCodec } from '../../wire/json-codec';
import type { Readable } from '../../wire/wire-marker';
import {
  isReplyTopic,
  MQTT_DEFAULT_REPLY_PREFIX,
  nativeEnvelope,
  nativeProtocolVersion,
  nativeProperties,
  readMqtt,
} from './mqtt-native';
import { encodeRecord } from './mqtt-record';
import { MqttRoutes } from './mqtt-routes';
import { assertTopicLength, isOwnReply, replyTopic, toRequest } from './mqtt-wire';

const noReply: ReplyFn = () => {};
const NEST: Readable = { kind: 'nest', codec: jsonCodec };

/**
 * The MQTT transport's server: subscribes to each pattern as a topic filter (`+` and `#`
 * work, and `$share/<group>/...` shares one between servers) and answers a request on
 * `<topic>/reply`, one JSON packet per message. A message without an id is an event. On the
 * native wire a request names its client's own reply topic (see mqtt-native.ts), and is
 * answered there; one of the 'nest' wire is answered as above.
 *
 * `mqtt` reconnects by itself (every `reconnectPeriod` ms) and subscribes again after a
 * reconnect; messages published while the server was away are lost unless the session
 * persists (`clean: false` and QoS 1 or 2). Replies made while it is away are queued by
 * `mqtt` and published once it is back.
 */
export class MqttServerTransport implements ServerTransport {
  readonly name = 'MQTT';
  private client: MqttClient | undefined;
  private routes: MqttRoutes | undefined;
  private closing = false;
  /** Bumped by close(), so a listen() still starting gives up. */
  private epoch = 0;
  private lastError: Error | undefined;

  /** The wire it speaks, and the codec of its messages. */
  readonly wire: ResolvedWire;

  constructor(
    private readonly options: MqttTransportOptions,
    private readonly logger: ServerLogger,
    wire: WireOptions = {},
  ) {
    this.wire = resolveWire(wire, 'MQTT');
  }

  /** The protocol version it connects with (see nativeProtocolVersion). */
  private get protocolVersion(): 3 | 4 | 5 {
    if (this.options.protocolVersion !== undefined) return this.options.protocolVersion;
    return this.wire.wire === 'native' ? nativeProtocolVersion(this.wire.codec) : 4;
  }

  /** Its connection speaks MQTT 5. */
  private get v5(): boolean {
    return this.protocolVersion === 5;
  }

  private get replyPrefix(): string {
    return this.options.replyPrefix ?? MQTT_DEFAULT_REPLY_PREFIX;
  }

  /** The `mqtt` client, once listening: `(app.transport as MqttServerTransport).unwrap()`. */
  unwrap(): MqttClient {
    if (!this.client) throw new Error('MQTT: not listening yet (call listen() first)');
    return this.client;
  }

  async listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void> {
    const epoch = ++this.epoch;
    this.closing = false;
    const table = (this.routes = new MqttRoutes(routes, dispatcher));
    // A broker that refuses a connection (CONNACK error) is retried like any other failure.
    const client = await openMqtt(this.options, {
      reconnectOnConnackError: true,
      protocolVersion: this.protocolVersion,
    });
    if (epoch !== this.epoch) {
      await endClient(client, true);
      throw new Error('MQTT: could not listen: closed while starting');
    }
    this.client = client;
    client.on('error', (error) => this.onError(error));
    client.on('message', (topic, payload, packet) =>
      this.onMessage(dispatcher, table, topic, payload, packet),
    );
    // Without reconnects, the first failed attempt is the last.
    const attempts =
      this.options.reconnectPeriod === 0 ? 1 : (this.options.maxConnectionAttempts ?? -1);
    try {
      await firstConnect(client, attempts, () => this.lastError);
      this.watch(client);
      if (routes.length > 0) await this.subscribe(client, table, dispatcher);
    } catch (error) {
      await this.close();
      throw new Error(`MQTT: could not listen: ${asError(error).message}`, { cause: error });
    }
  }

  /** Unsubscribe, and don't subscribe again on a reconnect. Replies still go out. */
  async stopAccepting(): Promise<void> {
    const client = this.client;
    const routes = this.routes?.routes ?? [];
    if (!client) return;
    client.options.resubscribe = false;
    if (!client.connected || routes.length === 0) return;
    await unsubscribeBounded(client, [...routes]);
  }

  async close(): Promise<void> {
    this.epoch++;
    this.closing = true;
    await this.stopAccepting();
    const client = this.client;
    this.client = undefined;
    // QoS 1 and 2 replies in flight get a moment to be acknowledged.
    if (client) await endClient(client, !client.connected);
  }

  /**
   * Subscribes to every route with `subscribeOptions`, or with the QoS its handlers declared
   * (`extras: { qos }`). Over MQTT 5, when routes may overlap, each has a subscription
   * identifier of its own (see MqttRoutes), so each is a SUBSCRIBE of its own.
   */
  private async subscribe(
    client: MqttClient,
    table: MqttRoutes,
    dispatcher: MessageDispatcher,
  ): Promise<void> {
    const base = this.options.subscribeOptions ?? { qos: 0 };
    // A broker may not support subscription identifiers (CONNACK says so): copies are then
    // told apart as over MQTT 3.1.1.
    const available = client.connackPacket?.properties?.subscriptionIdentifiersAvailable;
    const v5 = table.overlap && this.v5 && available !== false && available !== 0;
    const groups = new Map<string, { topics: string[]; options: Record<string, unknown> }>();
    for (const route of table.routes) {
      const qos = dispatcher.extrasOf?.(route)?.qos;
      const level: MqttQoS = qos === 0 || qos === 1 || qos === 2 ? qos : base.qos;
      const key = v5 ? route : String(level);
      const group = groups.get(key) ?? { topics: [], options: { ...base, qos: level } };
      if (v5)
        group.options.properties = {
          ...base.properties,
          subscriptionIdentifier: table.idOf(route),
        };
      group.topics.push(route);
      groups.set(key, group);
    }
    await Promise.all(
      [...groups.values()].map(
        ({ topics, options }) =>
          new Promise<void>((resolve, reject) =>
            client.subscribe(topics, options as never, (error, granted) => {
              if (error) return reject(error);
              const refused = (granted ?? []).filter((g) => g.qos === 128).map((g) => g.topic);
              if (refused.length > 0)
                return reject(
                  new Error(`the broker refused the subscription to ${refused.join(', ')}`),
                );
              resolve();
            }),
          ),
      ),
    );
  }

  private onMessage(
    dispatcher: MessageDispatcher,
    table: MqttRoutes,
    topic: string,
    payload: Buffer,
    packet: MqttPacket,
  ): void {
    if (this.closing) return;
    const read = readMqtt(this.wire, payload, packet);
    const { reading, replyTo, correlationData } = read;
    if (reading.kind === 'refused') return this.refuse(topic, reading.reason, read);
    const value = read.value;
    if (isOwnReply(topic, value, table.routes, this.replyPrefix)) return;
    // A native reply (no pattern) on a topic a `#` filter of this server matches.
    if (reading.kind === 'native' && (value as { pattern?: unknown }).pattern === undefined) return;
    const parsed = toRequest(value, topic);
    const request = { ...parsed, pattern: table.routeOf(topic, parsed.id !== undefined) };
    if (!table.isChosenCopy(packet, request.pattern, request.id)) return;
    let reply = noReply;
    if (request.id !== undefined) {
      const native = reading.kind === 'native';
      if (native && !isReplyTopic(this.replyPrefix, replyTo))
        return this.logger.warn(
          `MQTT: dropped a request on "${topic}": its reply topic isn't under "${this.replyPrefix}/r/"`,
        );
      const to = native ? (replyTo as string) : replyTopic(topic);
      try {
        // Checked before the handler runs: none of its replies could be published.
        assertTopicLength(to);
      } catch (error) {
        return this.logger.warn(`${asError(error).message}: dropped a request on "${topic}"`);
      }
      reply = (out) => this.publish(to, out, reading, correlationData);
    }
    dispatcher.dispatch(request, () => new MqttContext([topic, packet]), reply);
  }

  /**
   * A message this side can't read (another codec or version, by its MQTT 5 marker): logged,
   * and a request answered in the 'nest' format (JSON), which every client reads.
   */
  private refuse(topic: string, reason: string, read: ReturnType<typeof readMqtt>): void {
    this.logger.warn(`${reason}: dropped a message on "${topic}"`);
    if (!isReplyTopic(this.replyPrefix, read.replyTo)) return;
    const id = read.correlationData?.toString();
    const out = { id, err: reason, status: 'error', isDisposed: true } as WritePacket;
    this.publish(read.replyTo, out).catch(() => {});
  }

  /**
   * Publishes a reply as its request was read: a native one in the native envelope (with the
   * MQTT 5 properties over MQTT 5), one of the 'nest' wire in its format.
   */
  private publish(
    topic: string,
    out: WritePacket,
    reading: Readable = NEST,
    correlationData?: Buffer,
  ): Promise<void> {
    const native = reading.kind === 'native';
    let encoded: ReturnType<typeof encodeRecord>;
    try {
      const packet = native ? nativeEnvelope(out) : (out as Record<string, unknown>);
      encoded = encodeRecord(packet, 'response', undefined, reading.codec);
    } catch (error) {
      throw new ReplySerializationError(error);
    }
    // JSON goes without MQTT 5 properties (see mqtt-native).
    if (native && this.v5 && reading.codec !== jsonCodec)
      encoded.options = nativeProperties(encoded.options, reading.codec, { correlationData });
    const client = this.client;
    if (!client || client.disconnecting) throw new ReplyClosedError();
    return new Promise<void>((resolve, reject) =>
      client.publish(topic, encoded.body, encoded.options, (error) => {
        if (!error) return resolve();
        reject(this.client === client ? error : new ReplyClosedError());
      }),
    );
  }

  private onError(error: Error & { code?: string | number }): void {
    this.lastError = error;
    if (isUnreachable(error)) this.logger.warn(`MQTT: ${error.message}`);
    else this.logger.error('MQTT: client error', error);
  }

  private watch(client: MqttClient): void {
    let lost = false;
    const onLost = () => {
      if (this.client !== client || this.closing || lost) return;
      lost = true;
      this.logger.warn('MQTT: lost the connection to the broker; reconnecting');
    };
    client.on('offline', onLost);
    client.on('close', () => {
      if (this.client !== client || this.closing) return;
      onLost();
      // `mqtt` won't reconnect (reconnectPeriod 0): nothing will arrive any more.
      if (this.options.reconnectPeriod === 0)
        this.logger.error(
          'MQTT: the connection closed for good (reconnectPeriod is 0); no more messages will arrive',
        );
    });
    client.on('connect', () => {
      if (this.client !== client || !lost) return;
      lost = false;
      this.logger.warn('MQTT: reconnected to the broker');
    });
  }
}
