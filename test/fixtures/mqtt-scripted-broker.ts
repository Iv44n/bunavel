/**
 * A scripted MQTT broker on 127.0.0.1 for the bunavel client's tests: it reads the client's
 * packets with `mqtt-packet`, answers CONNECT (CONNACK, `connack` to change it) and PINGREQ
 * by itself, and hands every packet to `onPacket`, where a test answers as it wants.
 */
import type { Socket, TLSOptions } from 'bun';
import { mqttPacket } from './mqtt-codec-helpers';

export type Packet = Record<string, unknown> & { cmd: string };

export interface BrokerConn {
  /** 1 for the first connection, 2 for the next... */
  n: number;
  send(packet: Packet): void;
  raw(bytes: Uint8Array): void;
  /** Drop the connection. */
  drop(): void;
}

export interface ScriptedBroker {
  url: string;
  /** Every packet received, with the connection it came on. */
  received: Array<{ n: number; packet: Packet }>;
  /** Data chunks received, in all. */
  chunks: number;
  connections: number;
  /** The CONNACK of the n-th connection (`null`: none). Default: accepted. */
  connack: (n: number) => Packet | null;
  onPacket: (conn: BrokerConn, packet: Packet) => void;
  current: BrokerConn | undefined;
  stop(): void;
}

export function scriptedBroker(version: 4 | 5, tls?: TLSOptions): ScriptedBroker {
  const broker: ScriptedBroker = {
    url: '',
    received: [],
    chunks: 0,
    connections: 0,
    connack: () => ({ cmd: 'connack', returnCode: 0, reasonCode: 0, sessionPresent: false }),
    onPacket: () => {},
    current: undefined,
    stop: () => server.stop(true),
  };
  const server = Bun.listen<{ conn: BrokerConn; parser: ReturnType<typeof mqttPacket.parser> }>({
    hostname: '127.0.0.1',
    port: 0,
    tls,
    socket: {
      open(s: Socket<{ conn: BrokerConn; parser: ReturnType<typeof mqttPacket.parser> }>) {
        const conn: BrokerConn = {
          n: ++broker.connections,
          send: (p) => void s.write(mqttPacket.generate(p, { protocolVersion: version })),
          raw: (b) => void s.write(b),
          drop: () => s.terminate(),
        };
        const parser = mqttPacket.parser({ protocolVersion: version });

        parser.on('packet', (p) => {
          const packet = p as Packet;

          broker.received.push({ n: conn.n, packet });

          if (packet.cmd === 'connect') {
            broker.current = conn;
            const ack = broker.connack(conn.n);

            if (ack) conn.send(ack);
          } else if (packet.cmd === 'pingreq') conn.send({ cmd: 'pingresp' });

          broker.onPacket(conn, packet);
        });
        s.data = { conn, parser };
      },
      data(s, chunk) {
        broker.chunks++;
        s.data.parser.parse(Buffer.from(chunk));
      },
    },
  });

  broker.url = `${tls ? 'mqtts' : 'mqtt'}://127.0.0.1:${server.port}`;

  return broker;
}

/** The packets of `cmd` received, as `[connection, packet]`. */
export const sent = (b: ScriptedBroker, cmd: string) =>
  b.received.filter((r) => r.packet.cmd === cmd);
