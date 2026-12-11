import { OutBuffer } from './mqtt-buffer';
import { resolveOptions, writeConnectOf, type ResolvedMqttOptions } from './mqtt-client-options';
import { MqttReasonError, reasonOf } from './mqtt-constants';
import { MqttConnection } from './mqtt-connection';
import type { ConnectionOwner } from './mqtt-connection-owner';
import { MqttEmitter } from './mqtt-emitter';
import { MqttInbound } from './mqtt-inbound';
import type { ConnackPacket, IncomingPacket } from './mqtt-packets';
import { Resubscriptions } from './mqtt-resubscribe';
import { MqttSession } from './mqtt-session';
import type { MqttTarget } from './mqtt-target';

/**
 * The connection side of bunavel's MQTT client (see BunavelMqttClient): connecting, the
 * packets read, the CONNACK, the close and the reconnects.
 */
export abstract class MqttClientBase extends MqttEmitter implements ConnectionOwner {
  connected = false;
  reconnecting = false;
  disconnecting = false;
  readonly options: ResolvedMqttOptions;
  connackPacket: ConnackPacket | undefined;
  protected readonly target: MqttTarget;
  protected readonly session: MqttSession;
  protected readonly inbound = new MqttInbound();
  protected readonly subs = new Resubscriptions();
  protected conn: MqttConnection | undefined;
  protected connackTimer: ReturnType<typeof setTimeout> | undefined;
  protected reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  protected attempts = 0;
  protected firstConnection = true;
  protected started = false;
  /** A refused CONNACK without reconnectOnConnackError: the next close is final. */
  protected suppressed = false;
  /** Set by end(): runs once the connection closed. */
  protected ending: (() => void) | undefined;

  constructor(url: string, options: Record<string, unknown> = {}) {
    super();
    const { target, resolved } = resolveOptions(url, options);

    this.target = target;
    this.options = resolved;
    this.session = new MqttSession(() => this.options.protocolVersion === 5);
    this.on('newListener', (event) => {
      if (event === 'packetsend')
        this.session.trace = (cmd) => this.emitSafely('packetsend', { cmd });
    });
    // A CONNECT that can't be encoded (an unknown property...) throws here, not later.
    writeConnectOf(new OutBuffer(), this.options);

    // Once the caller could attach listeners: a connect that fails at once (bad TLS material
    // throws in Bun.connect) reports its error and close to them. With manualConnect, the
    // caller starts it with connect() once its listeners are on.
    if (options.manualConnect !== true)
      queueMicrotask(() => {
        if (!this.disconnecting) this.connect();
      });
  }

  protected get v5(): boolean {
    return this.options.protocolVersion === 5;
  }

  /** The socket, as `stream`: destroy() drops it. */
  get stream(): { destroy(): void } | undefined {
    const conn = this.conn;

    return conn && { destroy: () => conn.terminate('destroyed') };
  }

  /** Starts the first connection. */
  abstract connect(): this;

  protected dial(): void {
    const conn = new MqttConnection(this.target, this.options.maxPacketSize, this.v5, this);

    this.conn = conn;
    const o = this.options;

    writeConnectOf(conn.out, o);
    this.session.trace?.('connect');
    this.connackTimer = setTimeout(() => {
      if (this.conn !== conn || this.connected) return;

      this.emitError(new Error('connack timeout'));
      conn.terminate('connack timeout');
    }, o.connectTimeout);
    void conn.open();
  }

  onPackets(conn: MqttConnection, packets: IncomingPacket[]): void {
    if (conn !== this.conn) return;

    const traced = this.listenerCount('packetreceive') > 0;

    for (const packet of packets) {
      // A handler (or a listener) closed it: the rest of the chunk is not for this client.
      if (conn !== this.conn || conn.isClosed) return;

      if (traced) this.emitSafely('packetreceive', packet);

      switch (packet.cmd) {
        case 'publish': {
          const take = this.inbound.receive(conn, packet, this.v5);

          if (typeof take === 'string') return conn.terminate(take);

          if (take) this.deliver(packet);

          break;
        }

        case 'puback':
        case 'pubrec':
        case 'pubcomp':
          this.session.onPublishAck(packet);

          if (this.disconnecting && this.session.flights.size === 0)
            this.emitSafely('outgoingEmpty');

          break;
        case 'pubrel':
          this.inbound.release(conn, packet.messageId, this.v5);
          break;
        case 'suback':
        case 'unsuback':
          if (this.session.onSubscribeAck(packet) === 'mismatch') {
            this.emitError(
              new MqttReasonError(
                `Protocol error: a ${packet.cmd} with the wrong number of reason codes`,
                0x82,
              ),
            );

            return conn.terminate(`a ${packet.cmd} with the wrong number of reason codes`);
          }

          if (this.disconnecting && this.session.flights.size === 0)
            this.emitSafely('outgoingEmpty');

          break;
        case 'pingresp':
          conn.pong();
          break;
        case 'connack':
          this.onConnack(conn, packet);
          break;

        case 'disconnect': {
          const rc = packet.reasonCode;

          this.emitSafely('disconnect', packet);

          if (rc >= 0x80)
            this.emitError(new MqttReasonError(`Disconnected by the broker: ${reasonOf(rc)}`, rc));

          return conn.terminate(`disconnected by the broker (${reasonOf(rc)})`);
        }

        case 'auth':
          this.emitError(
            new Error("MQTT: the broker sent AUTH; enhanced authentication isn't supported"),
          );

          return conn.terminate('enhanced authentication is not supported');
      }
    }
  }

  protected onConnack(conn: MqttConnection, packet: ConnackPacket): void {
    clearTimeout(this.connackTimer);

    if (this.connected) {
      this.emitError(new MqttReasonError('Protocol error: a second CONNACK', 0x82));

      return conn.terminate('a second CONNACK');
    }

    const rc = packet.reasonCode;

    if (rc !== 0) {
      this.suppressed = !this.options.reconnectOnConnackError;
      // Before terminate(), whose close event fires at once: the caller learns why first.
      const why = packet.v311
        ? "the broker doesn't speak MQTT 5; set protocolVersion: 4"
        : reasonOf(rc);

      this.emitError(new MqttReasonError(`Connection refused: ${why}`, rc));

      return conn.terminate(`refused: ${why}`);
    }

    const props = packet.properties ?? {};

    // A Receive Maximum of 0 is a protocol error (MQTT 5, 3.2.2.3.3).
    if (props.receiveMaximum === 0) {
      this.emitError(new MqttReasonError('Protocol error: a CONNACK with Receive Maximum 0', 0x82));

      return conn.terminate('a CONNACK with Receive Maximum 0');
    }

    const o = this.options;

    this.connackPacket = packet;
    this.connected = true;
    this.reconnecting = false;
    this.attempts = 0;

    if (typeof props.assignedClientIdentifier === 'string')
      o.clientId = props.assignedClientIdentifier;

    this.session.receiveMaximum = Number(props.receiveMaximum ?? 65_535);
    this.session.maximumPacketSize = Number(props.maximumPacketSize ?? Infinity);
    const resumed = !o.clean && (o.protocolVersion < 4 || packet.sessionPresent);

    this.inbound.reset(resumed);
    // Over MQTT 5, a session that was asked for and not resumed lost what was in flight.
    this.session.attach(conn, !(this.v5 && !o.clean && !resumed));

    if (!this.firstConnection && o.resubscribe && (o.clean || !packet.sessionPresent))
      this.session.prepend(this.subs.ops());

    this.firstConnection = false;
    this.session.pump();
    const keepalive = Number(props.serverKeepAlive ?? o.keepalive);

    conn.startKeepalive(keepalive, o.pingTimeout ?? keepalive * 1000, () => {
      this.emitError(new Error('Keepalive timeout'));
      conn.terminate('keepalive timeout');
    });
    this.emitSafely('connect', packet);
  }

  onClose(conn: MqttConnection, error: (Error & { code?: string | number }) | undefined): void {
    if (conn !== this.conn) return;

    this.conn = undefined;
    clearTimeout(this.connackTimer);
    this.connected = false;
    this.session.detach();

    if (error?.code && !this.disconnecting) this.emitError(error);

    if (!this.disconnecting && !this.suppressed && this.options.reconnectPeriod > 0) {
      if (!this.reconnecting) {
        this.emitSafely('offline');
        this.reconnecting = true;
      }

      this.scheduleReconnect();
    }

    this.emitSafely('close');
    this.ending?.();
  }

  protected scheduleReconnect(): void {
    const { reconnectPeriod, reconnectMaxPeriod } = this.options;
    const delay = Math.min(reconnectPeriod * 2 ** this.attempts, reconnectMaxPeriod);

    this.attempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;

      if (this.disconnecting || this.conn) return;

      this.emitSafely('reconnect');
      this.dial();
    }, delay);
  }
}
