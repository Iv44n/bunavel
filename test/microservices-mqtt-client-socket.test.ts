/**
 * bunavel's MQTT client on its socket: what a tick publishes goes in one write, a socket
 * that can't take more holds the rest until it drains (in order, nothing lost), and
 * mqtts:// connects over TLS, refusing a certificate it can't verify. No real broker needed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createServer, type Socket as NetSocket } from 'node:net';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import { mqttTarget } from '../packages/microservices/src/transports/mqtt/client/mqtt-target';
import { mqttPacket } from './fixtures/mqtt-codec-helpers';
import { scriptedBroker, sent } from './fixtures/mqtt-scripted-broker';
import { haveCerts, pem } from './fixtures/mqtt-tls-cert';

const cleanup: Array<() => unknown> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(5);
  }
}

function client(url: string, options: Record<string, unknown> = {}) {
  const c = new BunavelMqttClient(url, { reconnectPeriod: 0, ...options });
  const errors: Error[] = [];

  c.on('error', (e) => errors.push(e));
  cleanup.push(() => c.endAsync(true));

  return { c, errors };
}

describe('bunavel MQTT client socket', () => {
  test('what one tick publishes goes out in one socket write', async () => {
    // The broker speaks 3.1.1: the client is told to, whatever its default.
    const broker = scriptedBroker(4);

    cleanup.push(() => broker.stop());
    const { c } = client(broker.url, { protocolVersion: 4 });

    await until(() => c.connected);
    const before = broker.chunks;

    for (let i = 0; i < 200; i++) c.publish('t', `m${i}`, { qos: 0 });

    await until(() => sent(broker, 'publish').length === 200);
    expect(broker.chunks - before).toBe(1);
  });

  test('a socket that takes nothing holds the rest until it drains, in order', async () => {
    // A 3.1.1 broker that stops reading after CONNECT, until resume(); it parses what it
    // reads as it arrives.
    let peer: NetSocket | undefined;
    let bytes = 0;
    const packets: Array<{ payload: Buffer }> = [];
    const parser = mqttPacket.parser({ protocolVersion: 4 });

    parser.on('packet', (p) => packets.push(p as { payload: Buffer }));

    const read = (chunk: Buffer) => {
      bytes += chunk.length;
      parser.parse(chunk);
    };

    const server = createServer((s) => {
      peer = s;
      s.once('data', (d: Buffer) => {
        s.write(Buffer.from([0x20, 2, 0, 0]));
        s.pause();
        s.on('data', read);
        read(d.subarray(d[1]! + 2));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(
      () => new Promise((resolve) => server.close(resolve)),
      () => peer?.destroy(),
    );
    const { port } = server.address() as { port: number };
    const { c } = client(`mqtt://127.0.0.1:${port}`, { protocolVersion: 4 });

    await until(() => c.connected);
    const chunk = Buffer.alloc(1 << 20);
    let written = 0;
    const count = 48;

    for (let i = 0; i < count; i++) {
      chunk.fill(i);
      c.publish('big', Buffer.from(chunk), { qos: 0 }, (e) => void (e ? undefined : written++));
    }

    await Bun.sleep(300);
    // Socket buffers took some; the rest waits for 'drain'.
    expect(written).toBeLessThan(count);
    peer!.resume();
    // A write's callback means the client's socket took the bytes, not that the broker read
    // them: wait for both.
    await until(() => written === count, 15_000);
    await until(() => packets.length >= count, 15_000);
    expect(bytes).toBeGreaterThan(count << 20);
    expect(packets.length).toBe(count);
    expect(packets.map((p) => p.payload[0])).toEqual(Array.from({ length: count }, (_, i) => i));
  }, 30_000);
});

describe.skipIf(!haveCerts)('bunavel MQTT client over TLS', () => {
  test('mqtts:// connects with the CA given, and refuses a certificate it cannot verify', async () => {
    const broker = scriptedBroker(5, { key: pem('key.pem'), cert: pem('cert.pem') });

    cleanup.push(() => broker.stop());
    expect(broker.url.startsWith('mqtts://')).toBe(true);

    broker.onPacket = (conn, p) => {
      if (p.cmd === 'publish') conn.send({ cmd: 'puback', messageId: p.messageId });
    };

    const ok = client(broker.url, { protocolVersion: 5, ca: pem('cert.pem') });

    await until(() => ok.c.connected);
    await new Promise<void>((resolve, reject) =>
      ok.c.publish('t', 'over tls', { qos: 1 }, (e) => (e ? reject(e) : resolve())),
    );
    expect(sent(broker, 'publish').map((r) => String(r.packet.payload))).toEqual(['over tls']);
    const untrusted = client(broker.url, { protocolVersion: 5 });

    await until(() => untrusted.errors.length > 0);
    expect(untrusted.errors[0]!.message).toMatch(/^TLS: /);
    expect(untrusted.c.connected).toBe(false);
    expect(sent(broker, 'connect').length).toBe(1);
  });
});

describe('bunavel MQTT client URLs', () => {
  test('schemes, default ports, credentials and TLS options', () => {
    expect(mqttTarget('mqtt://u%40x:p%3A@broker')).toMatchObject({
      hostname: 'broker',
      port: 1883,
      tls: undefined,
      username: 'u@x',
      password: 'p:',
      label: 'mqtt://broker:1883',
    });
    expect(mqttTarget('broker:1999')).toMatchObject({
      hostname: 'broker',
      port: 1999,
      tls: undefined,
    });
    expect(mqttTarget('mqtts://broker')).toMatchObject({
      port: 8883,
      tls: { serverName: 'broker' },
    });
    // Bun.connect reads `tls: {}` as no TLS: an IP address with no options is `true`.
    expect(mqttTarget('ssl://10.0.0.1').tls).toBe(true);
    expect(mqttTarget('tls://[::1]:9000')).toMatchObject({
      hostname: '::1',
      port: 9000,
      tls: true,
      label: 'tls://[::1]:9000',
    });
    expect(
      mqttTarget('mqtt://broker', { tls: true, ca: 'CA', rejectUnauthorized: false }).tls,
    ).toEqual({
      ca: 'CA',
      rejectUnauthorized: false,
      serverName: 'broker',
    });
    expect(() => mqttTarget('ws://broker')).toThrow(/WebSockets/);
    expect(() => mqttTarget('mqtt://broker:0')).toThrow(/not a port/);
    let message = '';

    try {
      mqttTarget('redis://u:secret@broker');
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toStartWith('MQTT: a broker URL starts with one of');
    expect(message).not.toContain('secret');
  });
});
