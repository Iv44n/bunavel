import type { MqttConnection } from './mqtt-connection';
import type { IncomingPacket } from './mqtt-packets';

/** What a connection reports to its client. */
export interface ConnectionOwner {
  /** Packets read from one chunk, in order. */
  onPackets(conn: MqttConnection, packets: IncomingPacket[]): void;
  /** The socket closed (or never opened): once per connection, with why when known. */
  onClose(conn: MqttConnection, error: (Error & { code?: string | number }) | undefined): void;
}
