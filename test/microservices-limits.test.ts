// Receive-side limits, odd replies and peers, TLS, pattern limits, and what's missing when
// `bunavel/microservices` was never loaded.
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Socket } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  encodeFrame,
  EventPattern,
  FrameDecoder,
  MessagePattern,
  patternToRoute,
  RpcException,
  Transport,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import {
  captureLogs,
  closeAll,
  rawConnection,
  startTcp,
  tcpClient,
  until,
} from './fixtures/microservices-helpers';

afterEach(closeAll);

const events: number[] = [];
let hangs = 0;

@Controller()
class Odd {
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
  @MessagePattern('bigint')
  bigint() {
    return { n: 1n };
  }
  @MessagePattern('cycle')
  cycle() {
    const a: Record<string, unknown> = {};

    a.self = a;

    return a;
  }
  @MessagePattern('hang')
  async hang() {
    hangs++;
    await Bun.sleep(5000);
  }
  @EventPattern('event')
  event(n: number) {
    events.push(n);
  }
}
@Module({ controllers: [Odd] })
class OddModule {}

async function startWith(options: Record<string, unknown>, drainTimeout?: number) {
  const app: MicroserviceApplication = await Bunavel.createMicroservice(OddModule, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: 0, ...options },
    drainTimeout,
  });
  const logs = captureLogs();

  app.logger = logs.logger;
  await app.listen();

  return { app, logs, close: () => app.close() };
}

describe('receive-side limits', () => {
  test('a frame left incomplete past incompleteMessageTimeout closes the connection', async () => {
    const { app, logs, close } = await startWith({ incompleteMessageTimeout: 100 });

    try {
      const peer = await rawConnection(app.port!);

      peer.write('100#{"pattern":"ec');
      await until(() => peer.closed, 2000);
      expect(logs.warnings.some((w) => w.includes('incompleteMessageTimeout'))).toBe(true);
      // An idle connection between frames is fine.
      const idle = await rawConnection(app.port!);

      await Bun.sleep(250);
      expect(idle.closed).toBe(false);
    } finally {
      await close();
    }
  });

  test('a frame trickling in past messageReceiveTimeout closes the connection', async () => {
    const { app, logs, close } = await startWith({ messageReceiveTimeout: 300 });

    try {
      const peer = await rawConnection(app.port!);

      peer.write('1000#');

      for (let i = 0; i < 20 && !peer.closed; i++) {
        peer.write('{');
        await Bun.sleep(50);
      }

      expect(peer.closed).toBe(true);
      expect(logs.warnings.some((w) => w.includes('messageReceiveTimeout'))).toBe(true);
    } finally {
      await close();
    }
  });

  test('maxConnections refuses connections past the limit', async () => {
    const { app, logs, close } = await startWith({ maxConnections: 1 });

    try {
      const first = await rawConnection(app.port!);
      // Closed on arrival: the connect itself may fail with ECONNRESET.
      const second = await rawConnection(app.port!).catch(() => null);

      if (second) await until(() => second.closed);

      expect(first.closed).toBe(false);
      expect(logs.warnings.some((w) => w.includes('maxConnections (1)'))).toBe(true);
      first.write(encodeFrame({ pattern: 'echo', data: 'still served', id: '1' }));
      await until(() => first.frames.length === 1);
      expect(first.frames[0]).toEqual({ response: 'still served', isDisposed: true, id: '1' });
    } finally {
      await close();
    }
  });

  test('a million one-byte reads decode in linear time', () => {
    const decoder = new FrameDecoder(16 * 1024 * 1024);
    const frame = new TextEncoder().encode(`999998#"${'a'.repeat(999_996)}"`);
    const out: unknown[] = [];
    const started = performance.now();

    for (let i = 0; i < frame.length; i++)
      decoder.push(frame.subarray(i, i + 1), (m) => void out.push(m));

    expect(performance.now() - started).toBeLessThan(5000);
    expect(out).toEqual(['a'.repeat(999_996)]);
  });
});

describe('replies and peers', () => {
  test('a reply JSON cannot encode sends the internal-error reply, logged', async () => {
    const { port, logs } = await startTcp(OddModule);
    const client = tcpClient(port, 2000);

    for (const pattern of ['bigint', 'cycle']) {
      const error = (await client
        .send(pattern, null)
        .toPromise()
        .catch((e: unknown) => e)) as RpcException;

      expect(error).toBeInstanceOf(RpcException);
      expect(error.getError()).toEqual({ status: 'error', message: 'Internal server error' });
    }

    expect(logs.errors.map((e) => e.message)).toEqual([
      'Could not reply to "bigint"',
      'Could not reply to "cycle"',
    ]);
  });

  test('a reply with `err: null` is a success', async () => {
    const decoder = new FrameDecoder(16 * 1024 * 1024);
    const server = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data(socket: Socket<undefined>, chunk) {
          decoder.push(chunk, (message) => {
            const { id } = message as { id: string };

            socket.write(encodeFrame({ err: null, response: 42, isDisposed: true, id }));
          });
        },
      },
    });

    try {
      // The fake server speaks the 'nest' wire's framing.
      const client = createClient({
        transport: Transport.TCP,
        wire: 'nest',
        options: { host: '127.0.0.1', port: server.port },
        timeout: 1000,
      });

      expect(await client.send('x', 1)).toBe(42);
      await client.close();
    } finally {
      server.stop(true);
    }
  });

  test('concurrent next() calls on a reply stream each get the next value', async () => {
    @Controller()
    class Slow {
      @MessagePattern('two')
      async *two() {
        yield 1;
        await Bun.sleep(50);
        yield 2;
      }
    }
    @Module({ controllers: [Slow] })
    class M {}
    const { port } = await startTcp(M);
    const it = tcpClient(port).send('two', null)[Symbol.asyncIterator]();

    expect(await Promise.all([it.next(), it.next(), it.next()])).toEqual([
      { done: false, value: 1 },
      { done: false, value: 2 },
      { done: true, value: undefined },
    ]);
  });

  test('events that arrive while the server drains are still handled', async () => {
    const { app, logs, close } = await startWith({}, 500);
    const client = tcpClient(app.port!, 10_000);

    hangs = 0;
    events.length = 0;
    const hung = client
      .send('hang', null)
      .toPromise()
      .catch((e: unknown) => e);

    await until(() => hangs === 1);
    const closing = close();

    await Bun.sleep(50);

    for (let i = 0; i < 3; i++) await client.emit('event', i);

    await closing;
    expect(events).toEqual([0, 1, 2]);
    await hung;
    expect(logs.warnings.filter((w) => w.includes('drainTimeout'))).toHaveLength(1);
  });
});

describe('TLS', () => {
  test('`tls: true` on a server is refused: it has no certificate', async () => {
    const error = await Bunavel.createMicroservice(OddModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0, tls: true },
    }).catch((e: unknown) => e);

    expect((error as Error).message).toContain('`tls: true` gives the server no certificate');
  });

  const openssl = Bun.which('openssl');
  const dir = mkdtempSync(join(tmpdir(), 'bunavel-ms-tls-'));

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const haveCerts =
    openssl !== null &&
    Bun.spawnSync(
      [
        openssl,
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        'key.pem',
        '-out',
        'cert.pem',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
      ],
      { cwd: dir, stderr: 'ignore' },
    ).exitCode === 0;

  test.skipIf(!haveCerts)('request–response over TLS; a client must trust the CA', async () => {
    const pem = (name: string) => readFileSync(join(dir, name), 'utf8');
    const { app, close } = await startWith({ tls: { key: pem('key.pem'), cert: pem('cert.pem') } });

    try {
      const trusted = createClient({
        transport: Transport.TCP,
        options: { host: '127.0.0.1', port: app.port!, tls: { ca: pem('cert.pem') } },
      });

      expect(await trusted.send('echo', 'over tls')).toBe('over tls');
      await trusted.close();
      const untrusted = createClient({
        transport: Transport.TCP,
        options: { host: '127.0.0.1', port: app.port!, tls: true },
        timeout: 1000,
      });

      expect(
        await untrusted
          .send('echo', 1)
          .toPromise()
          .catch((e: unknown) => e),
      ).toBeInstanceOf(Error);
      await untrusted.close();
    } finally {
      await close();
    }
  });
});

describe('pattern limits', () => {
  const keys = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 1]));
  let deep: Record<string, unknown> = { leaf: 1 };

  for (let i = 0; i < 6; i++) deep = { d: deep };

  test('a part past a limit becomes a marker', () => {
    // Expected strings are what @nestjs/microservices 12.6's transformPatternToRoute returns.
    expect(patternToRoute(keys(20))).toStartWith('{"k0":1,"k1":1,"k10":1');
    expect(patternToRoute(keys(21))).toBe('[TOO_MANY_KEYS]');
    expect(patternToRoute({ a: keys(21) })).toBe('{"a":[TOO_MANY_KEYS]}');
    expect(patternToRoute({ ['k'.repeat(257)]: 1 })).toBe('[KEY_TOO_LONG]');
    expect(patternToRoute({ a: 'v'.repeat(5000) })).toBe('{"a":[VALUE_TOO_LONG]}');
    expect(patternToRoute(deep)).toBe('{"d":{"d":{"d":{"d":{"d":{"d":[MAX_DEPTH_REACHED]}}}}}}');
    const total = { a: keys(20), b: keys(20), c: keys(20), d: keys(20), e: keys(20), f: keys(1) };

    expect(patternToRoute(total)).toBe('[TOO_MANY_KEYS]');
    // A string value can't spell a marker: values are quoted, markers are not.
    expect(patternToRoute({ a: '[VALUE_TOO_LONG]' })).toBe('{"a":"[VALUE_TOO_LONG]"}');
  });

  test('a handler pattern past a limit is refused when decorated', () => {
    expect(() => MessagePattern({ a: 'v'.repeat(5000) })).toThrow(
      '@MessagePattern: pattern exceeds the limits of a route',
    );
    expect(() => EventPattern(keys(21))).toThrow('@EventPattern: pattern exceeds the limits');
  });

  test('a client pattern past a limit gets no handler', async () => {
    const { port } = await startTcp(OddModule);
    const error = (await tcpClient(port)
      .send(keys(30), null)
      .toPromise()
      .catch((e: unknown) => e)) as RpcException;

    expect(error).toBeInstanceOf(RpcException);
  });
});

describe('without bunavel/microservices loaded', () => {
  test('connectMicroservice() and createMicroservice() name the missing import', () => {
    const run = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, 'fixtures/microservices-unloaded.ts')],
      {
        stderr: 'pipe',
      },
    );
    const out = run.stdout.toString();

    expect(out).toContain(
      "connectMicroservice() needs the microservices package: import 'bunavel/microservices'",
    );
    expect(out).toContain('Bunavel.createMicroservice() needs the microservices package');
    expect(run.exitCode).toBe(0);
  });

  test('a second copy of @bunavel/http still finds the host, hybrid and standalone', () => {
    const run = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, 'fixtures/microservices-two-http.ts')],
      { stderr: 'pipe' },
    );

    expect(run.stderr.toString()).toBe('');
    expect(run.stdout.toString()).toBe('hybrid: 42\nstandalone: 2\n');
    expect(run.exitCode).toBe(0);
  });
});
