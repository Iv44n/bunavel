/**
 * Reference packets for the bunavel MQTT client's codec tests, made with `mqtt-packet` (the
 * codec `mqtt` uses), and a seeded random source so a fuzz failure can be replayed.
 */
import { createRequire } from 'node:module';
import { PacketReader } from '../../packages/microservices/src/transports/mqtt/client/mqtt-decoder';
import {
  decodePacket,
  type IncomingPacket,
} from '../../packages/microservices/src/transports/mqtt/client/mqtt-packets';

interface MqttPacketLib {
  generate(packet: Record<string, unknown>, opts?: { protocolVersion: number }): Buffer;
  parser(opts?: { protocolVersion: number }): {
    on(event: 'packet', fn: (p: Record<string, unknown>) => void): void;
    on(event: 'error', fn: (e: Error) => void): void;
    parse(buf: Buffer): number;
  };
}

/** `mqtt-packet`, as `mqtt` depends on it. */
export const mqttPacket = createRequire(require.resolve('mqtt'))('mqtt-packet') as MqttPacketLib;

/** Packets a broker sends, for one protocol version. */
export function brokerPackets(v: 4 | 5): Array<Record<string, unknown>> {
  const props = v === 5;
  const big = Buffer.alloc(3000, 7);

  return [
    {
      cmd: 'connack',
      sessionPresent: true,
      ...(props
        ? {
            reasonCode: 0,
            properties: {
              receiveMaximum: 20,
              maximumPacketSize: 1 << 20,
              topicAliasMaximum: 10,
              subscriptionIdentifiersAvailable: true,
              userProperties: { a: 'b', c: ['d', 'e'] },
              assignedClientIdentifier: 'assigned',
            },
          }
        : { returnCode: 0 }),
    },
    { cmd: 'publish', topic: 'a/b', payload: Buffer.from('hi'), qos: 0, retain: false, dup: false },
    {
      cmd: 'publish',
      topic: 'ünïcødé/✓',
      payload: big,
      qos: 1,
      messageId: 7,
      retain: true,
      dup: true,
      ...(props
        ? {
            properties: {
              contentType: 'application/json',
              responseTopic: 'r/1',
              correlationData: Buffer.from('cid'),
              userProperties: { k: 'v' },
              subscriptionIdentifier: [3, 4],
              messageExpiryInterval: 60,
              payloadFormatIndicator: true,
            },
          }
        : {}),
    },
    {
      cmd: 'publish',
      topic: 'q2',
      payload: Buffer.alloc(0),
      qos: 2,
      messageId: 65535,
      retain: false,
      dup: false,
    },
    { cmd: 'puback', messageId: 1, ...(props ? { reasonCode: 0x10 } : {}) },
    { cmd: 'pubrec', messageId: 2 },
    { cmd: 'pubrel', messageId: 3 },
    { cmd: 'pubcomp', messageId: 4 },
    { cmd: 'suback', messageId: 5, granted: [0, 1, 2, 128] },
    { cmd: 'unsuback', messageId: 6, ...(props ? { granted: [0, 17] } : {}) },
    { cmd: 'pingresp' },
    ...(props
      ? [{ cmd: 'disconnect', reasonCode: 0x8b, properties: { reasonString: 'bye' } }]
      : []),
  ];
}

/** Every packet `reader` reads from `chunks`, decoded. */
export function readAll(
  chunks: Buffer[],
  v5: boolean,
  reader = new PacketReader(1 << 20),
): IncomingPacket[] {
  const out: IncomingPacket[] = [];

  for (const chunk of chunks)
    reader.push(chunk, (first, buf, start, end) =>
      out.push(decodePacket(first, buf, start, end, v5)),
    );

  return out;
}

/** A seeded PRNG (mulberry32). */
export function random(seed: number): () => number {
  let a = seed >>> 0;

  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;

    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `buf` cut into chunks of random sizes (1 to `max` bytes). */
export function chop(buf: Buffer, rand: () => number, max: number): Buffer[] {
  const out: Buffer[] = [];

  for (let at = 0; at < buf.length;) {
    const n = 1 + Math.floor(rand() * max);

    out.push(Buffer.from(buf.subarray(at, at + n)));
    at += n;
  }

  return out;
}
