/**
 * The MQTT transport's wire helpers, without a broker: topic matching, topic checks, and
 * how records become PUBLISH options.
 */
import { describe, expect, setSystemTime, test } from 'bun:test';
import { MqttRecordBuilder } from 'bunavel/microservices';
import type { MqttPacket } from '../packages/microservices/src/transports/mqtt/mqtt-package';
import { encodeRecord } from '../packages/microservices/src/transports/mqtt/mqtt-record';
import {
  COPY_WINDOW,
  MqttRoutes,
  SEEN_IDS,
} from '../packages/microservices/src/transports/mqtt/mqtt-routes';
import {
  assertPublishTopic,
  isOwnReply,
  matchTopic,
  toReply,
  toRequest,
} from '../packages/microservices/src/transports/mqtt/mqtt-wire';
import { isReplyTopic, readMqtt } from '../packages/microservices/src/transports/mqtt/mqtt-native';
import { jsonCodec } from '../packages/microservices/src/wire/json-codec';

describe('MQTT wire helpers', () => {
  test('topic filters: + is one level, a final # the rest and its parent', () => {
    expect(matchTopic('a/+/c', 'a/b/c')).toBe(true);
    expect(matchTopic('a/+/c', 'a/b/x/c')).toBe(false);
    expect(matchTopic('a/#', 'a')).toBe(true);
    expect(matchTopic('a/#', 'a/b/c')).toBe(true);
    expect(matchTopic('a/b', 'a/b/c')).toBe(false);
  });

  test('a $ topic matches no leading wildcard, only a filter naming it', () => {
    expect(matchTopic('#', '$SYS/broker/uptime')).toBe(false);
    expect(matchTopic('+/broker/uptime', '$SYS/broker/uptime')).toBe(false);
    expect(matchTopic('$SYS/#', '$SYS/broker/uptime')).toBe(true);
    expect(matchTopic('$SYS/+/uptime', '$SYS/broker/uptime')).toBe(true);
  });

  test('a topic name holding a wildcard or U+0000, or too long, is refused', () => {
    expect(() => assertPublishTopic('a/+/b')).toThrow('is not a topic name');
    expect(() => assertPublishTopic('a/#')).toThrow('is not a topic name');
    expect(() => assertPublishTopic('a\u0000b')).toThrow('is not a topic name');
    expect(() => assertPublishTopic('é'.repeat(32_768))).toThrow('65535 bytes');
    expect(() => assertPublishTopic('a/b')).not.toThrow();
  });

  test('own replies: an id and no pattern, on a /reply topic no filter asks for', () => {
    const reply = { id: '1', response: 2, isDisposed: true };
    expect(isOwnReply('t/x/reply', reply, ['t/#'])).toBe(true);
    expect(isOwnReply('t/x/reply', reply, ['t/#', 't/+/reply'])).toBe(false);
    expect(isOwnReply('t/x/reply', { pattern: 'p', data: 1, id: '1' }, ['t/#'])).toBe(false);
    expect(isOwnReply('t/x', reply, ['t/#'])).toBe(false);
  });

  test("replies and refusals on a native client's reply topic are own replies too", () => {
    const refusal = { id: '1', err: 'refused', status: 'error', isDisposed: true };
    expect(isOwnReply('bv/r/abc', refusal, ['#'], 'bv')).toBe(true);
    expect(isOwnReply('bv/r/abc', { err: 'refused', isDisposed: true }, ['#'], 'bv')).toBe(true);
    // Unless a handler asks for them by name; and a packet with a pattern is a request.
    expect(isOwnReply('bv/r/abc', refusal, ['#', 'bv/r/+'], 'bv')).toBe(false);
    expect(isOwnReply('bv/r/abc', { pattern: 'p', data: 1 }, ['#'], 'bv')).toBe(false);
  });

  test('a reply topic a server would publish on is a topic name', () => {
    expect(isReplyTopic('bv', 'bv/r/abc')).toBe(true);
    for (const topic of [
      'bv/r/#',
      'bv/r/+',
      'bv/r/a/#',
      'bv/r/a\u0000b',
      `bv/r/${'x'.repeat(70_000)}`,
    ])
      expect(isReplyTopic('bv', topic)).toBe(false);
  });

  test('a binary payload a JSON server drops says how to read it', () => {
    const read = readMqtt({ wire: 'native', codec: jsonCodec }, Buffer.from([0xb1, 0xff, 0x00]));
    expect(read.reading.kind).toBe('refused');
    expect(read.reading.kind === 'refused' && read.reading.reason).toContain(
      "binary payloads of other publishers need a codec that decodes them, or wire: 'nest'",
    );
  });

  test('foreign messages and replies', () => {
    expect(toRequest({ from: 'x' }, 'r')).toEqual({ pattern: 'r', data: { from: 'x' } });
    expect(toRequest({ pattern: 'p', data: 1, id: 3 }, 'r')).toEqual({
      pattern: 'r',
      data: 1,
      id: 3,
    });
    expect(toReply({ id: 1, other: true })).toEqual({
      id: 1,
      response: { id: 1, other: true },
      isDisposed: true,
    });
  });

  test('records: QoS and properties go on the PUBLISH; empty user properties are left out', () => {
    const record = new MqttRecordBuilder(5)
      .setQoS(1)
      .setProperties({ userProperties: { a: '1' } })
      .build();
    expect(encodeRecord({ pattern: 'p', data: record }, 'data', { a: '0', b: '2' })).toEqual({
      body: '{"pattern":"p","data":5}',
      options: { qos: 1, properties: { userProperties: { a: '1', b: '2' } } },
    });
    // A broker drops a message whose user properties are an empty object.
    expect(encodeRecord({ pattern: 'p', data: 1 }, 'data', {}).options).toEqual({});
    expect(encodeRecord({ pattern: 'p', data: 1 }, 'data').options).toEqual({});
  });

  test('MQTT 3.1.1 copies: dropped by id on overlapping filters only, briefly, and bounded', () => {
    const routes = new MqttRoutes(['a/+', 'a/#', 'b'], { dispatch() {} });
    const packet = (topic: string, dup = false) => ({ topic, dup }) as MqttPacket;
    // a/x matches two filters: its second copy is dropped; a retransmission (dup) isn't.
    expect(routes.isChosenCopy(packet('a/x'), 'a/+', 1)).toBe(true);
    expect(routes.isChosenCopy(packet('a/x'), 'a/+', 1)).toBe(false);
    expect(routes.isChosenCopy(packet('a/x', true), 'a/+', 1)).toBe(true);
    // b matches one filter only: a reused id runs again.
    expect(routes.isChosenCopy(packet('b'), 'b', 1)).toBe(true);
    expect(routes.isChosenCopy(packet('b'), 'b', 1)).toBe(true);
    // Events aren't told apart.
    expect(routes.isChosenCopy(packet('a/x'), 'a/+', undefined)).toBe(true);
    expect(routes.isChosenCopy(packet('a/x'), 'a/+', undefined)).toBe(true);
    // Remembered for COPY_WINDOW ms only.
    const start = Date.now();
    try {
      setSystemTime(new Date(start));
      expect(routes.isChosenCopy(packet('a/y'), 'a/+', 'w')).toBe(true);
      setSystemTime(new Date(start + COPY_WINDOW + 1));
      expect(routes.isChosenCopy(packet('a/y'), 'a/+', 'w')).toBe(true);
    } finally {
      setSystemTime();
    }
    // At most SEEN_IDS: the oldest is forgotten first.
    for (let i = 0; i < SEEN_IDS + 10; i++) routes.isChosenCopy(packet('a/z'), 'a/+', `n${i}`);
    expect(routes.remembered).toBeLessThanOrEqual(SEEN_IDS);
    expect(routes.isChosenCopy(packet('a/z'), 'a/+', 'n0')).toBe(true);
    expect(routes.isChosenCopy(packet('a/z'), 'a/+', `n${SEEN_IDS + 9}`)).toBe(false);
  });
});
