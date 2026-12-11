import { PUBACK, PUBCOMP, PUBREC } from './mqtt-constants';
import type { MqttConnection } from './mqtt-connection';
import { writeAck } from './mqtt-encoder';
import type { PublishPacket } from './mqtt-packets';

/**
 * What the broker publishes to the client: each PUBLISH acknowledged as its QoS wants (a
 * PUBACK, or a PUBREC then a PUBCOMP for its PUBREL), a QoS 2 message received again before
 * its PUBREL dropped (it was handed over already), and MQTT 5 topic aliases resolved.
 */
export class MqttInbound {
  /** Ids of QoS 2 messages handed over and not released yet. */
  readonly qos2 = new Set<number>();
  /** Topic aliases the broker set on this connection. */
  private aliases: Map<number, string> | undefined;

  /** A new connection: its aliases start over, and unless the session resumed, the QoS 2 ids. */
  reset(resumed: boolean): void {
    this.aliases = undefined;

    if (!resumed) this.qos2.clear();
  }

  /**
   * Acknowledges `packet`; returns whether to hand it over, or an error when the connection
   * must be dropped (an unknown topic alias).
   */
  receive(conn: MqttConnection, packet: PublishPacket, v5: boolean): boolean | string {
    const alias = v5 ? (packet.properties?.topicAlias as number | undefined) : undefined;

    if (alias !== undefined) {
      const aliases = (this.aliases ??= new Map());

      if (packet.topic) aliases.set(alias, packet.topic);
      else packet.topic = aliases.get(alias) ?? '';

      if (!packet.topic) return 'an unknown topic alias';
    }

    const id = packet.messageId!;

    if (packet.qos === 1) {
      writeAck(conn.out, PUBACK, id, v5);
      conn.schedule();
    } else if (packet.qos === 2) {
      writeAck(conn.out, PUBREC, id, v5);
      conn.schedule();

      if (this.qos2.has(id)) return false;

      this.qos2.add(id);
    }

    return true;
  }

  /** A PUBREL: the id is free again, and the PUBCOMP goes. */
  release(conn: MqttConnection, id: number, v5: boolean): void {
    this.qos2.delete(id);
    writeAck(conn.out, PUBCOMP, id, v5);
    conn.schedule();
  }
}
