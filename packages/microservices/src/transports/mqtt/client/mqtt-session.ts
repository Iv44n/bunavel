import { MqttReasonError, PUBREL, reasonOf } from './mqtt-constants';
import { callSafely } from './mqtt-emitter';
import type { MqttConnection } from './mqtt-connection';
import {
  publishSize,
  writeAck,
  writePublish,
  writeSubscribe,
  writeUnsubscribe,
  type PublishFields,
  type SubscriptionFields,
} from './mqtt-encoder';
import type { MqttProperties } from './mqtt-properties';
import type { AckPacket, SubackPacket } from './mqtt-packets';

export type Callback = (error?: Error | null) => void;
export type SubscribeCallback = (
  error: Error | null,
  granted?: Array<{ topic: string; qos: number }>,
) => void;

/** Something to send, in the order it was asked for. */
export type Op =
  | { kind: 'publish'; fields: PublishFields; cb: Callback }
  | {
      kind: 'subscribe';
      subs: SubscriptionFields[];
      properties?: MqttProperties;
      cb: SubscribeCallback;
    }
  | { kind: 'unsubscribe'; topics: string[]; properties?: MqttProperties; cb: Callback };

/** Sent and waiting for its acknowledgement, by packet id. */
type Flight =
  | { kind: 'publish'; fields: PublishFields; cb: Callback }
  | { kind: 'pubrel'; cb: Callback }
  | Extract<Op, { kind: 'subscribe' }>
  | Extract<Op, { kind: 'unsubscribe' }>;

const MAX_ID = 65_535;

/**
 * The client's session: what waits to be sent (in order), and what was sent and waits
 * for its acknowledgement, by packet id. QoS 1 and 2 messages (and a QoS 2 PUBREL) stay
 * in flight across connections and are sent again, DUP set, after a reconnect; SUBSCRIBE
 * and UNSUBSCRIBE fail with their connection. At most `receiveMaximum` QoS 1 and 2
 * messages are in flight (the broker's, over MQTT 5): the next waits for an
 * acknowledgement, and what was asked after it waits behind it.
 */
export class MqttSession {
  private readonly queue: Op[] = [];
  private queueHead = 0;
  readonly flights = new Map<number, Flight>();
  private lastId = 0;
  private publishing = 0;
  private conn: MqttConnection | undefined;
  /** The broker's limits (MQTT 5 CONNACK). */
  receiveMaximum = MAX_ID;
  maximumPacketSize = Infinity;

  /** Set while something listens to `packetsend`: told the type of each packet sent. */
  trace: ((cmd: string) => void) | undefined;

  constructor(private readonly v5: () => boolean) {}

  get queued(): number {
    return this.queue.length - this.queueHead;
  }

  /** Sends `op` now when it can, else queues it. */
  submit(op: Op): void {
    if (this.conn && this.queued === 0 && this.send(op)) return;

    this.queue.push(op);
  }

  /** Connected: what was in flight is sent again, then what waited is sent. */
  attach(conn: MqttConnection, resend: boolean): void {
    const v5 = this.v5();

    // A snapshot: settling one must not send (and so resend) what waits meanwhile.
    for (const [id, flight] of Array.from(this.flights)) {
      if (flight.kind === 'publish') {
        if (!resend) {
          this.settle(
            id,
            flight,
            new Error('Session lost: the message was sent but not acknowledged'),
          );
          continue;
        }

        flight.fields.dup = true;
        writePublish(conn.out, flight.fields, v5, publishSize(flight.fields, v5));
        this.trace?.('publish');
      } else if (flight.kind === 'pubrel') {
        if (!resend) {
          this.settle(
            id,
            flight,
            new Error('Session lost before PUBCOMP: the outcome of the QoS 2 message is unknown'),
          );
          continue;
        }

        writeAck(conn.out, PUBREL, id, v5);
        this.trace?.('pubrel');
      }
    }

    this.conn = conn;
    conn.schedule();
  }

  /** Puts `ops` first in line (a reconnect's SUBSCRIBEs, ahead of what waited). */
  prepend(ops: Op[]): void {
    this.queue.splice(this.queueHead, 0, ...ops);
  }

  /** Disconnected: SUBSCRIBE and UNSUBSCRIBE in flight fail; messages stay. */
  detach(): void {
    this.conn = undefined;
    const lost = new Error('Connection closed');

    for (const [id, flight] of this.flights)
      if (flight.kind === 'subscribe' || flight.kind === 'unsubscribe')
        this.settle(id, flight, lost);
  }

  /** Sends what waits, in order, as far as the receive maximum lets it. */
  pump(): void {
    while (this.conn && this.queueHead < this.queue.length) {
      if (!this.send(this.queue[this.queueHead]!)) break;

      this.queue[this.queueHead++] = undefined as never;
    }

    if (this.queueHead > 1024 && this.queueHead * 2 > this.queue.length) {
      this.queue.splice(0, this.queueHead);
      this.queueHead = 0;
    }
  }

  /** Fails everything waiting and in flight. */
  failAll(error: Error): void {
    const ops = this.queue.splice(this.queueHead);

    this.queue.length = 0;
    this.queueHead = 0;

    for (const [id, flight] of this.flights) this.settle(id, flight, error);

    for (const op of ops) fail(op, error);
  }

  /**
   * trySend(), and an op whose encoding throws (properties the encoder refuses) fails and is
   * dropped, its bytes taken back, rather than stop everything queued behind it.
   */
  private send(op: Op): boolean {
    const out = this.conn!.out;
    const mark = out.pos;

    try {
      return this.trySend(op);
    } catch (error) {
      out.pos = mark;

      for (const [id, flight] of this.flights)
        if (
          flight === op ||
          (op.kind === 'publish' && 'fields' in flight && flight.fields === op.fields)
        ) {
          this.flights.delete(id);

          if (flight.kind === 'publish') this.publishing--;
        }

      fail(op, error instanceof Error ? error : new Error(String(error)));

      return true;
    }
  }

  private trySend(op: Op): boolean {
    const conn = this.conn!;
    const v5 = this.v5();

    if (op.kind === 'publish') {
      const f = op.fields;
      const size = publishSize(f, v5);

      if (size.total > this.maximumPacketSize) {
        const error = new Error(
          `MQTT: a message of ${size.total} bytes, over the broker's maximum packet size of ${this.maximumPacketSize}`,
        );

        callSafely(() => op.cb(error));

        return true;
      }

      if (f.qos === 0) {
        writePublish(conn.out, f, v5, size);
        this.trace?.('publish');
        conn.afterWrite((error) => callSafely(() => op.cb(error)));

        return true;
      }

      if (this.publishing >= this.receiveMaximum) return false;

      const id = this.nextId();

      if (id === undefined) return false;

      f.id = id;
      this.publishing++;
      this.flights.set(id, { kind: 'publish', fields: f, cb: op.cb });
      writePublish(conn.out, f, v5, size);
      this.trace?.('publish');
      conn.schedule();

      return true;
    }

    const id = this.nextId();

    if (id === undefined) return false;

    this.flights.set(id, op);

    if (op.kind === 'subscribe') writeSubscribe(conn.out, id, op.subs, v5, op.properties);
    else writeUnsubscribe(conn.out, id, op.topics, v5, op.properties);

    this.trace?.(op.kind);
    conn.schedule();

    return true;
  }

  /**
   * A PUBACK, PUBREC or PUBCOMP. Returns false when it answers nothing in flight (or the
   * wrong thing): a PUBREC is then still released, as the spec wants.
   */
  onPublishAck(packet: AckPacket): boolean {
    const id = packet.messageId;
    const flight = this.flights.get(id);
    const failed = packet.reasonCode >= 0x80;
    const error = failed
      ? new MqttReasonError(`Publish error: ${reasonOf(packet.reasonCode)}`, packet.reasonCode)
      : undefined;

    if (packet.cmd === 'pubrec') {
      if (!flight || flight.kind !== 'publish' || flight.fields.qos !== 2) {
        if (this.conn) writeAck(this.conn.out, PUBREL, id, this.v5(), this.v5() ? 0x92 : 0);

        this.conn?.schedule();

        return false;
      }

      if (failed) return (this.settle(id, flight, error), true);

      this.flights.set(id, { kind: 'pubrel', cb: flight.cb });

      if (this.conn) {
        writeAck(this.conn.out, PUBREL, id, this.v5());
        this.trace?.('pubrel');
        this.conn.schedule();
      }

      return true;
    }

    const expected = packet.cmd === 'puback' ? 'publish' : 'pubrel';

    if (!flight || flight.kind !== expected) return false;

    if (expected === 'publish' && (flight as { fields: PublishFields }).fields.qos !== 1)
      return false;

    this.settle(id, flight, error);

    return true;
  }

  /** A SUBACK or UNSUBACK. */
  onSubscribeAck(packet: SubackPacket): boolean | 'mismatch' {
    const id = packet.messageId;
    const flight = this.flights.get(id);
    const kind = packet.cmd === 'suback' ? 'subscribe' : 'unsubscribe';

    if (!flight || flight.kind !== kind) return false;

    // One reason code per subscription (MQTT 3.1.1 UNSUBACKs carry none): else a protocol
    // error, as mqtt.js treats it.
    const expected = flight.kind === 'subscribe' ? flight.subs.length : flight.topics.length;

    if ((kind === 'subscribe' || packet.granted.length > 0) && packet.granted.length !== expected)
      return 'mismatch';

    this.flights.delete(id);
    const refused = packet.granted.find((code) => code >= 0x80);

    if (flight.kind === 'subscribe') {
      const granted = flight.subs.map((s, i) => ({
        topic: s.topic,
        qos: packet.granted[i] ?? 0x80,
      }));
      const error =
        refused === undefined
          ? null
          : new MqttReasonError(`Subscribe error: ${reasonOf(refused)}`, refused);

      callSafely(() => flight.cb(error, granted));
    } else {
      const error =
        refused === undefined
          ? null
          : new MqttReasonError(`Unsubscribe error: ${reasonOf(refused)}`, refused);

      callSafely(() => flight.cb(error));
    }

    this.pump();

    return true;
  }

  private settle(id: number, flight: Flight, error?: Error): void {
    this.flights.delete(id);

    if (flight.kind === 'publish' || flight.kind === 'pubrel') this.publishing--;

    callSafely(() => flight.cb(error ?? null));

    if (this.conn) this.pump();
  }

  private nextId(): number | undefined {
    if (this.flights.size >= MAX_ID) return undefined;

    let id = this.lastId;

    do id = id >= MAX_ID ? 1 : id + 1;
    while (this.flights.has(id));

    this.lastId = id;

    return id;
  }
}

function fail(op: Op, error: Error): void {
  callSafely(() => op.cb(error));
}
