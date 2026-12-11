/**
 * bunavel's MQTT client when things go wrong: TLS options on a plaintext URL, a name
 * mismatch, a connect that fails at once or can't be encoded (through the transport), a
 * DISCONNECT to a slow reader, throwing callbacks, options it can't honour, a SUBSCRIBE lost
 * with its connection, packets after a listener closed the connection, and values too long for MQTT. No real
 * broker needed.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createServer, type Socket as NetSocket } from 'node:net';
import { join } from 'node:path';
import { MqttClientTransport, MqttServerTransport } from 'bunavel/microservices/mqtt';
import { BunavelMqttClient } from '../packages/microservices/src/transports/mqtt/client/bunavel-mqtt-client';
import { resolveOptions } from '../packages/microservices/src/transports/mqtt/client/mqtt-client-options';
import { mqttTarget } from '../packages/microservices/src/transports/mqtt/client/mqtt-target';
import { captureLogs } from './fixtures/microservices-helpers';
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

const broker = (version: 4 | 5, tls?: Parameters<typeof scriptedBroker>[1]) => {
  const b = scriptedBroker(version, tls);

  cleanup.push(() => b.stop());

  return b;
};

/** A transport server's listen() and a transport client's emit(), with these options. */
async function throughTransport(options: Record<string, unknown>) {
  const server = new MqttServerTransport({ client: 'bunavel', ...options }, captureLogs().logger);
  const listened = await Promise.race([
    server.listen({ dispatch: () => {} } as never, ['t']).then(
      () => 'listening',
      (e: Error) => e.message,
    ),
    Bun.sleep(3000).then(() => 'hung'),
  ]);

  await server.close();
  const proxy = new MqttClientTransport({ client: 'bunavel', ...options });
  const emitted = await Promise.race([
    proxy.emit({ pattern: 't', data: 1 }).then(
      () => 'emitted',
      (e: Error) => e.message,
    ),
    Bun.sleep(3000).then(() => 'hung'),
  ]);

  await proxy.close();

  return { listened, emitted };
}

describe('bunavel MQTT client robustness', () => {
  test('cert and key on mqtt:// mean TLS; a ca alone there is refused', () => {
    expect(mqttTarget('mqtt://broker', { cert: 'C', key: 'K' })).toMatchObject({
      port: 8883,
      tls: { cert: 'C', key: 'K', serverName: 'broker' },
      label: 'mqtts://broker:8883',
    });
    expect(() => mqttTarget('mqtt://broker', { ca: 'CA' })).toThrow(/not TLS; use mqtts:/);
    expect(mqttTarget('mqtt://broker', { ca: 'CA', tls: true }).tls).toMatchObject({ ca: 'CA' });
  });

  test.skipIf(!haveCerts)('cert and key on mqtt:// connect over TLS', async () => {
    const b = broker(5, { key: pem('key.pem'), cert: pem('cert.pem') });
    const port = new URL(b.url).port;
    const tls = { cert: pem('cert.pem'), key: pem('key.pem'), ca: pem('cert.pem') };
    const { c } = client(`mqtt://127.0.0.1:${port}`, { protocolVersion: 5, ...tls });

    await until(() => c.connected);
  });

  test.skipIf(!haveCerts)(
    'a certificate for another name: lax connects, strict sends nothing',
    async () => {
      const other = { key: pem('other-key.pem'), cert: pem('other-cert.pem') };
      const b = broker(5, other);
      const ca = pem('other-cert.pem');
      const strict = client(b.url, { protocolVersion: 5, ca });

      await until(() => strict.errors.length > 0);
      expect(strict.errors[0]!.message).toMatch(/^TLS: /);
      expect(sent(b, 'connect')).toEqual([]);
      const lax = client(b.url, { protocolVersion: 5, ca, rejectUnauthorized: false });

      await until(() => lax.c.connected);
    },
  );

  test('bad TLS material fails listen() and emit() (reconnectPeriod 0)', async () => {
    const result = await throughTransport({
      url: 'mqtts://127.0.0.1:1',
      cert: 'not a PEM',
      key: 'not a PEM',
      reconnectPeriod: 0,
    });

    expect(result.listened).toStartWith('MQTT: could not listen');
    expect(result.emitted).toStartWith('Could not connect to MQTT');
  });

  test('a CONNECT that cannot be encoded fails listen() and emit() at once', async () => {
    const password = { url: 'mqtt://127.0.0.1:1', protocolVersion: 4, password: 'p' };
    const a = await throughTransport(password);

    expect(a.listened).toContain('a password needs a username');
    expect(a.emitted).toContain('a password needs a username');
    const will = { topic: 'w', payload: 'x', properties: { bogus: 1 } };
    const b = await throughTransport({ url: 'mqtt://127.0.0.1:1', protocolVersion: 5, will });

    expect(b.listened).toContain('unknown MQTT 5 property "bogus"');
  });

  test('a graceful end to a slow reader writes everything, then a whole DISCONNECT', async () => {
    let peer: NetSocket | undefined;
    const packets: Array<{ cmd: string }> = [];
    const parser = mqttPacket.parser({ protocolVersion: 4 });

    parser.on('packet', (p) => packets.push(p as { cmd: string }));
    const server = createServer((s) => {
      peer = s;
      s.once('data', (d: Buffer) => {
        s.write(Buffer.from([0x20, 2, 0, 0]));
        s.pause();
        s.on('data', (chunk: Buffer) => parser.parse(chunk));
        parser.parse(d);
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
    const count = 24;

    for (let i = 0; i < count; i++) c.publish('big', Buffer.alloc(1 << 20, i), { qos: 0 });

    let ended = false;

    c.end(false, () => (ended = true));
    await Bun.sleep(100);
    peer!.resume();
    await until(() => ended);
    await until(() => packets.at(-1)?.cmd === 'disconnect');
    expect(packets.filter((p) => p.cmd === 'publish').length).toBe(count);
  });

  test('throwing callbacks and listeners neither lose the rest of a chunk nor the connection', async () => {
    const script = join(import.meta.dir, 'fixtures', 'mqtt-throwing-callback.ts');
    const run = Bun.spawnSync([process.execPath, script], { stderr: 'pipe' });
    const out = JSON.parse(run.stdout.toString()) as Record<string, unknown>;

    expect(out).toEqual({
      messages: ['m1', 'm2'],
      connected: true,
      uncaught: ['a connect listener threw', 'a publish callback threw'],
    });
  });

  test("options it can't honour are refused, not ignored", () => {
    for (const option of [
      { servers: [{ host: 'a', port: 1 }] },
      { socksProxy: 'socks5://p' },
      { unixSocket: true },
      { path: '/tmp/mqtt.sock' },
      { keepalive: 70_000 },
    ])
      expect(() => resolveOptions('mqtt://broker', option)).toThrow(
        /use client: 'mqtt.js'|keepalive/,
      );
  });

  test('a SUBSCRIBE lost with its connection is not made again on reconnect', async () => {
    const b = broker(4);

    b.onPacket = (conn, p) => {
      if (p.cmd === 'subscribe' && conn.n === 1) conn.drop();
    };

    const { c } = client(b.url, { protocolVersion: 4, reconnectPeriod: 20 });

    await until(() => c.connected);
    let failed: Error | null = null;

    c.subscribe('lost', {}, (e) => (failed = e));
    await until(() => failed !== null && c.connected && b.connections === 2);
    await Bun.sleep(100);
    expect(sent(b, 'subscribe').map((r) => r.n)).toEqual([1]);
  });

  test('packets after a listener closed the connection are not handled', async () => {
    const b = broker(4);

    b.onPacket = (conn, p) => {
      if (p.cmd !== 'subscribe') return;

      const gen = (packet: Record<string, unknown>) =>
        mqttPacket.generate(packet, { protocolVersion: 4 });
      const message = (n: number) => gen({ cmd: 'publish', topic: 's', payload: `m${n}`, qos: 0 });

      conn.raw(Buffer.concat([message(1), message(2)]));
    };

    const { c } = client(b.url, { protocolVersion: 4 });
    const messages: string[] = [];

    c.on('message', (_t, payload) => {
      messages.push(String(payload));
      c.stream?.destroy();
    });
    await until(() => c.connected);
    c.subscribe('s');
    await until(() => !c.connected);
    await Bun.sleep(50);
    expect(messages).toEqual(['m1']);
  });

  test('a topic over 65535 bytes is refused', async () => {
    const b = broker(4);
    const { c } = client(b.url, { protocolVersion: 4 });
    const error = await new Promise<Error | null | undefined>((resolve) =>
      c.publish('x'.repeat(65_536), 'p', { qos: 0 }, resolve),
    );

    expect(error?.message).toBe('MQTT: a topic over 65535 bytes');
  });
});
