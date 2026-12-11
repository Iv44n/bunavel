/**
 * The bunavel MQTT client's codec: packets round-trip against `mqtt-packet` (both ways, MQTT
 * 3.1.1 and 5), and the incremental decoder is fuzzed: split at every byte, random
 * concatenations and chunk sizes, random and mutated bytes, and oversized or malformed
 * lengths. The decoder only ever reads packets or throws MqttProtocolError, and holds no
 * more than one packet's bytes. No broker needed.
 */
import { describe, expect, test } from 'bun:test';
import { OutBuffer } from '../packages/microservices/src/transports/mqtt/client/mqtt-buffer';
import { MqttProtocolError } from '../packages/microservices/src/transports/mqtt/client/mqtt-constants';
import { PacketReader } from '../packages/microservices/src/transports/mqtt/client/mqtt-decoder';
import {
  publishSize,
  writeAck,
  writeConnect,
  writeDisconnect,
  writePingreq,
  writePublish,
  writeSubscribe,
  writeUnsubscribe,
} from '../packages/microservices/src/transports/mqtt/client/mqtt-encoder';
import { decodePacket } from '../packages/microservices/src/transports/mqtt/client/mqtt-packets';
import { brokerPackets, chop, mqttPacket, random, readAll } from './fixtures/mqtt-codec-helpers';

const VERSIONS = [4, 5] as const;

/** What a decoded packet should equal, from the `mqtt-packet` packet it was made of. */
function expected(p: Record<string, unknown>, v: 4 | 5): Record<string, unknown> {
  switch (p.cmd) {
    case 'connack':
      return {
        cmd: 'connack',
        sessionPresent: p.sessionPresent,
        reasonCode: p.reasonCode ?? p.returnCode,
      };
    case 'publish':
      return {
        cmd: 'publish',
        topic: p.topic,
        payload: p.payload,
        qos: p.qos,
        retain: p.retain,
        dup: p.dup,
        ...(p.qos ? { messageId: p.messageId } : {}),
        ...(v === 5 && p.properties ? { properties: p.properties } : {}),
      };
    case 'suback':
      return { cmd: 'suback', messageId: p.messageId, granted: p.granted };
    case 'unsuback':
      return { cmd: 'unsuback', messageId: p.messageId, granted: p.granted ?? [] };
    case 'pingresp':
      return { cmd: 'pingresp' };
    case 'disconnect':
      return { cmd: 'disconnect', reasonCode: p.reasonCode, properties: p.properties };
    default:
      return { cmd: p.cmd, messageId: p.messageId, reasonCode: p.reasonCode ?? 0 };
  }
}

describe('MQTT codec: broker packets decode as mqtt-packet encodes them', () => {
  for (const v of VERSIONS)
    test(`MQTT ${v === 5 ? '5' : '3.1.1'}`, () => {
      const packets = brokerPackets(v);
      const got = readAll(
        packets.map((p) => mqttPacket.generate(p, { protocolVersion: v })),
        v === 5,
      );

      expect(got.length).toBe(packets.length);
      got.forEach((g, i) => expect(g).toMatchObject(expected(packets[i]!, v)));
      const connack = got[0] as { properties?: Record<string, unknown> };

      if (v === 5)
        expect(connack.properties).toEqual(packets[0]!.properties as Record<string, unknown>);
    });
});

describe('MQTT codec: client packets parse with mqtt-packet', () => {
  for (const v of VERSIONS)
    test(`MQTT ${v === 5 ? '5' : '3.1.1'}`, () => {
      const v5 = v === 5;
      const out = new OutBuffer(16);
      const props = v5
        ? { userProperties: { a: ['1', '2'] }, sessionExpiryInterval: 30 }
        : undefined;

      writeConnect(out, {
        protocolVersion: v,
        clientId: 'cid',
        clean: false,
        keepalive: 30,
        username: 'u',
        password: 'p',
        will: {
          topic: 'w',
          payload: 'gone',
          qos: 1,
          retain: true,
          properties: v5 ? { willDelayInterval: 2 } : undefined,
        },
        properties: props,
      });
      const pub = {
        topic: 't/ü',
        payload: 'x'.repeat(300),
        qos: 2,
        retain: true,
        dup: true,
        id: 9,
        properties: v5
          ? { contentType: 'c', correlationData: Buffer.from('z'), userProperties: { k: 'v' } }
          : undefined,
      };

      writePublish(out, pub, v5, publishSize(pub, v5));
      writeSubscribe(
        out,
        10,
        [
          { topic: 'a/#', qos: 1, nl: true, rap: true, rh: 2 },
          { topic: 'b', qos: 0 },
        ],
        v5,
        v5 ? { subscriptionIdentifier: 5 } : undefined,
      );
      writeUnsubscribe(out, 11, ['a/#', 'b'], v5);
      writeAck(out, 4, 12, v5);
      writeAck(out, 6, 13, v5);
      writePingreq(out);
      writeDisconnect(out, v5);
      const parsed: Array<Record<string, unknown>> = [];
      const parser = mqttPacket.parser({ protocolVersion: v });

      parser.on('packet', (p) => parsed.push(p));
      parser.on('error', (e) => {
        throw e;
      });
      parser.parse(Buffer.from(out.buf.subarray(0, out.pos)));
      expect(parsed.map((p) => p.cmd)).toEqual([
        'connect',
        'publish',
        'subscribe',
        'unsubscribe',
        'puback',
        'pubrel',
        'pingreq',
        'disconnect',
      ]);
      expect(parsed[0]).toMatchObject({
        clientId: 'cid',
        clean: false,
        keepalive: 30,
        username: 'u',
        protocolVersion: v,
      });
      expect(String(parsed[0]!.password)).toBe('p');
      expect(parsed[0]!.will).toMatchObject({ topic: 'w', qos: 1, retain: true });

      if (v5) expect(parsed[0]!.properties).toEqual(props!);

      expect(parsed[1]).toMatchObject({
        topic: 't/ü',
        qos: 2,
        retain: true,
        dup: true,
        messageId: 9,
      });
      expect(String(parsed[1]!.payload)).toBe(pub.payload);

      if (v5)
        expect(parsed[1]!.properties).toMatchObject({
          contentType: 'c',
          userProperties: { k: 'v' },
        });

      expect(parsed[2]).toMatchObject({ messageId: 10 });
      expect(
        (parsed[2]!.subscriptions as Array<{ topic: string; qos: number }>).map((s) => [
          s.topic,
          s.qos,
        ]),
      ).toEqual([
        ['a/#', 1],
        ['b', 0],
      ]);

      if (v5)
        expect((parsed[2]!.subscriptions as Array<Record<string, unknown>>)[0]).toMatchObject({
          nl: true,
          rap: true,
          rh: 2,
        });

      expect(parsed[3]).toMatchObject({ messageId: 11, unsubscriptions: ['a/#', 'b'] });
    });
});

describe('MQTT decoder fuzzing', () => {
  for (const v of VERSIONS) {
    const v5 = v === 5;
    const packets = brokerPackets(v).map((p) => mqttPacket.generate(p, { protocolVersion: v }));
    const stream = Buffer.concat(packets);
    const whole = readAll([stream], v5);

    test(`split at every byte (MQTT ${v})`, () => {
      for (let k = 0; k <= stream.length; k++)
        expect(readAll([stream.subarray(0, k), stream.subarray(k)], v5)).toEqual(whole);

      // And one byte at a time.
      const bytes = [...stream].map((b) => Buffer.from([b]));

      expect(readAll(bytes, v5)).toEqual(whole);
    });

    test(`random concatenations and chunk sizes (MQTT ${v})`, () => {
      const rand = random(v);

      for (let round = 0; round < 1500; round++) {
        const picks = Array.from({ length: 1 + Math.floor(rand() * 12) }, () =>
          Math.floor(rand() * packets.length),
        );
        const joined = Buffer.concat(picks.map((i) => packets[i]!));
        const want = picks.map((i) => whole[i]!);

        expect(readAll(chop(joined, rand, 1 + Math.floor(rand() * 64)), v5)).toEqual(want);
      }
    });

    test(`random and mutated bytes: protocol errors only, bounded memory (MQTT ${v})`, () => {
      const rand = random(100 + v);
      const max = 4096;
      let errors = 0;

      for (let round = 0; round < 20_000; round++) {
        let input: Buffer;

        if (round % 2 === 0) {
          input = Buffer.from(
            Array.from({ length: Math.floor(rand() * 64) }, () => Math.floor(rand() * 256)),
          );
        } else {
          input = Buffer.from(packets[Math.floor(rand() * packets.length)]!);

          for (let m = 0; m < 1 + Math.floor(rand() * 4); m++)
            input[Math.floor(rand() * input.length)] = Math.floor(rand() * 256);
        }

        const reader = new PacketReader(max);

        try {
          for (const chunk of chop(input, rand, 16)) {
            reader.push(chunk, (first, buf, start, end) =>
              decodePacket(first, buf, start, end, v5),
            );
            expect(reader.buffered).toBeLessThanOrEqual(max);
          }
        } catch (error) {
          if (!(error instanceof MqttProtocolError)) throw error;

          errors++;
        }
      }

      expect(errors).toBeGreaterThan(1000);
    });
  }

  test('a length over the maximum is refused from its header, before its bytes arrive', () => {
    const reader = new PacketReader(1024);
    // PUBLISH, Remaining Length 200 MB.
    const header = Buffer.from([0x30, 0x80, 0x80, 0x80, 0x64]);

    expect(() => reader.push(header, () => {})).toThrow(/over the maximum of 1024/);
    expect(reader.buffered).toBe(0);
    // A packet exactly at the maximum is read.
    const ok = new PacketReader(1024);
    const body = Buffer.alloc(1021);

    body.writeUInt16BE(1, 0);
    body[2] = 0x61;
    const frames: number[] = [];

    ok.push(Buffer.concat([Buffer.from([0x30, 0xfd, 0x07]), body]), (_f, _b, s, e) =>
      frames.push(e - s),
    );
    expect(frames).toEqual([1021]);
  });

  test('a Remaining Length of five bytes, and malformed headers, are protocol errors', () => {
    const cases = [
      [0x30, 0xff, 0xff, 0xff, 0xff, 0x01],
      [0x00, 0x00],
      [0x60, 0x02, 0x00, 0x01],
      [0x36, 0x00],
      [0x10, 0x00],
      [0x20, 0x03, 0x02, 0x00, 0x00],
      [0x30, 0x02, 0x00, 0x05],
      [0x32, 0x05, 0x00, 0x01, 0x61, 0x00, 0x00],
      [0x90, 0x02, 0x00, 0x01],
    ];

    for (const bytes of cases) {
      const reader = new PacketReader(1 << 20);

      expect(() =>
        reader.push(Buffer.from(bytes), (first, buf, start, end) =>
          decodePacket(first, buf, start, end, false),
        ),
      ).toThrow(MqttProtocolError);
    }
  });

  test('MQTT 5 properties that overrun their packet, repeat or are unknown are protocol errors', () => {
    const cases = [
      [0x20, 0x04, 0x00, 0x00, 0x09, 0x21],
      [0x20, 0x09, 0x00, 0x00, 0x06, 0x21, 0x00, 0x01, 0x21, 0x00, 0x01],
      [0x20, 0x05, 0x00, 0x00, 0x02, 0x7f, 0x00],
    ];

    for (const bytes of cases)
      expect(() =>
        new PacketReader(1 << 20).push(Buffer.from(bytes), (first, buf, start, end) =>
          decodePacket(first, buf, start, end, true),
        ),
      ).toThrow(MqttProtocolError);
  });
});
