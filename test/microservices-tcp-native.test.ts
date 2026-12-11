/**
 * TCP's native framing: byte-length frames after a preamble and a hello, a server that reads
 * both wires on one port, byte limits, and the errors of a peer on another wire or codec.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, FrameError, type ClientOptions } from 'bunavel/microservices';
import {
  encodeNativeFrame,
  FrameKind,
  frameBytes,
  NativeFrameDecoder,
  PREAMBLE,
} from '../packages/microservices/src/transports/tcp/native-frames';
import { decodePayload } from '../packages/microservices/src/transports/tcp/tcp-hello';
import { closeOpened, opened, P, start, tagged, tilde } from './fixtures/codec-fixtures';

afterEach(closeOpened);

/** A self-signed certificate for 127.0.0.1, when openssl is there. */
const certs = mkdtempSync(join(tmpdir(), 'bunavel-native-tls-'));

afterAll(() => rmSync(certs, { recursive: true, force: true }));
const openssl = Bun.which('openssl');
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
    { cwd: certs, stderr: 'ignore' },
  ).exitCode === 0;

const encoder = new TextEncoder();

/** The preamble and two frames, one with multi-byte text. */
function stream(): Uint8Array {
  const parts = [
    PREAMBLE,
    frameBytes(encodeNativeFrame(FrameKind.HELLO, '{"codec":"application/json"}')),
    frameBytes(encodeNativeFrame(FrameKind.REQUEST, '{"pattern":"é😀","data":"ü"}')),
  ];

  return Buffer.concat(parts);
}

const decodeAll = (chunks: Uint8Array[], max = 1024) => {
  const decoder = new NativeFrameDecoder(max);
  const out: Array<[number, string]> = [];

  for (const chunk of chunks)
    decoder.push(chunk, (kind, bytes, from, to) => {
      out.push([kind, new TextDecoder().decode(bytes.subarray(from, to))]);
    });

  return { out, buffered: decoder.hasBuffered };
};

describe('native frames', () => {
  test('split at every byte offset, they read the same', () => {
    const bytes = stream();
    const whole = decodeAll([bytes]);

    expect(whole.out).toEqual([
      [FrameKind.HELLO, '{"codec":"application/json"}'],
      [FrameKind.REQUEST, '{"pattern":"é😀","data":"ü"}'],
    ]);

    for (let at = 1; at < bytes.length; at++)
      expect(decodeAll([bytes.subarray(0, at), bytes.subarray(at)])).toEqual(whole);

    // One byte per read.
    expect(decodeAll([...bytes].map((b) => Uint8Array.of(b)))).toEqual(whole);
  });

  test('a frame longer than the limit, in bytes, is refused before it is buffered', () => {
    const big = frameBytes(encodeNativeFrame(FrameKind.REQUEST, 'é'.repeat(60))); // 120 bytes, 60 chars
    const decoder = new NativeFrameDecoder(100);

    expect(() => decoder.push(Buffer.concat([PREAMBLE, big.subarray(0, 6)]), () => {})).toThrow(
      new FrameError('Frame of 120 bytes exceeds 100'),
    );
  });

  test("a binary codec gets bytes of its own, not a view of the reader's buffer", () => {
    const decoder = new NativeFrameDecoder(100);
    const chunk = Buffer.concat([
      PREAMBLE,
      frameBytes(encodeNativeFrame(FrameKind.REQUEST, Uint8Array.of(1, 2, 3))),
    ]);
    const identity = { binary: true, decode: (b: Uint8Array) => b } as never;
    let got: Uint8Array | undefined;

    decoder.push(chunk, (_kind, bytes, from, to) => {
      got = decodePayload(identity, bytes, from, to) as Uint8Array;
    });
    chunk.fill(0);
    expect([...got!]).toEqual([1, 2, 3]);
  });

  test('a bad preamble or another version is refused', () => {
    expect(() => new NativeFrameDecoder(100).push(encoder.encode('12#'), () => {})).toThrow(
      'Not the native wire: bad preamble',
    );
    expect(() =>
      new NativeFrameDecoder(100).push(Uint8Array.of(0, 0x42, 0x4e, 0x56, 2), () => {}),
    ).toThrow('Native wire version 2; this side speaks version 1');
  });
});

/** A client of the TCP server `port`, on the client options given. */
function tcpClient(port: number, options: Partial<ClientOptions> = {}) {
  const client = createClient({
    transport: 'TCP',
    options: { host: '127.0.0.1', port, connectTimeout: 1000 },
    timeout: 3000,
    ...options,
  } as ClientOptions);

  opened.push(client);

  return client;
}

describe('the native wire over TCP', () => {
  test('a binary codec carries large and multi-byte payloads', async () => {
    const app = await start('TCP', { wire: 'native', codec: tagged });
    const client = tcpClient(app.port!, { wire: 'native', codec: tagged });
    const big = 'é😀'.repeat(300_000);

    expect(await client.send(P('echo'), big)).toEqual({ echoed: big });
    const items: number[] = [];

    for await (const n of client.send<number>(P('count'), 100, { credit: 8 })) items.push(n);

    expect(items).toEqual(Array.from({ length: 100 }, (_, i) => i));
  });

  test('one server reads both wires on one port, each answered in its own', async () => {
    const app = await start('TCP', { wire: 'native', codec: tagged });
    const native = tcpClient(app.port!, { wire: 'native', codec: tagged });
    const nest = tcpClient(app.port!, { wire: 'nest' });
    const [a, b] = await Promise.all([native.send(P('echo'), 1), nest.send(P('echo'), 2)]);

    expect([a, b]).toEqual([{ echoed: 1 }, { echoed: 2 }]);
  });

  test('maxBufferSize counts bytes on the native wire', async () => {
    // 'é' × 80 is about 120 characters of JSON (within 200 on the 'nest' wire), 200+ bytes.
    const app = await start('TCP', {
      wire: 'native',
      options: { host: '127.0.0.1', port: 0, maxBufferSize: 200 },
    });
    const data = 'é'.repeat(80);
    const nest = tcpClient(app.port!, { wire: 'nest' });

    expect(await nest.send(P('echo'), data)).toEqual({ echoed: data });
    const native = tcpClient(app.port!, { wire: 'native' });

    expect(await native.send(P('echo'), 'é')).toEqual({ echoed: 'é' });
    await expect(Promise.resolve(native.send(P('echo'), data))).rejects.toThrow(
      'Connection closed',
    );
  });

  test('another codec is refused in the hello, with the reason', async () => {
    const app = await start('TCP', { wire: 'native', codec: tagged });
    const client = tcpClient(app.port!, { wire: 'native', codec: tilde });

    await expect(client.connect()).rejects.toThrow(
      'TCP: the client encodes as "application/x-tilde"; this server\'s codec "tagged" reads "application/x-tagged"',
    );
    expect(app.logs.warnings.some((w) => w.includes('refused a connection'))).toBe(true);
  });

  test('a peer that leaves before the refusal is sent leaves the server running', async () => {
    const app = await start('TCP', { wire: 'native' });
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);

    process.on('unhandledRejection', onRejection);

    try {
      const hello = Buffer.concat([
        PREAMBLE,
        frameBytes(encodeNativeFrame(FrameKind.HELLO, '{"codec":"application/x-other"}')),
      ]);

      for (let i = 0; i < 20; i++) {
        const socket = await Bun.connect({
          hostname: '127.0.0.1',
          port: app.port!,
          socket: { data() {} },
        });

        socket.write(hello);
        socket.terminate();
      }

      await Bun.sleep(100);
      expect(rejections).toEqual([]);
      // The server still answers.
      const client = tcpClient(app.port!, { wire: 'native' });

      expect(await client.send(P('echo'), 'still')).toEqual({ echoed: 'still' });
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  test("a server on the 'nest' wire doesn't answer the hello", async () => {
    const app = await start('TCP', { wire: 'nest' });
    const client = tcpClient(app.port!, { wire: 'native' });

    await expect(client.connect()).rejects.toThrow(
      `127.0.0.1:${app.port} did not answer the bunavel hello; a @nestjs/microservices server needs wire: 'nest'`,
    );
  });

  test('close() during the hello gives the connection up at once', async () => {
    const silent = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });

    try {
      const client = tcpClient(silent.port, { wire: 'native' });
      const connecting = client.connect().catch((e: unknown) => e);

      await Bun.sleep(50);
      const began = Date.now();

      await client.close();
      expect(Date.now() - began).toBeLessThan(200);
      expect(String(await connecting)).toContain('Client closed');
    } finally {
      silent.stop(true);
    }
  });

  test.skipIf(!haveCerts)('the hello goes through TLS', async () => {
    const pem = (name: string) => readFileSync(join(certs, name), 'utf8');
    const app = await start('TCP', {
      wire: 'native',
      options: { host: '127.0.0.1', port: 0, tls: { key: pem('key.pem'), cert: pem('cert.pem') } },
    });
    const client = tcpClient(app.port!, {
      wire: 'native',
      options: { host: '127.0.0.1', port: app.port!, tls: { ca: pem('cert.pem') } },
    });

    expect(await client.send(P('echo'), 'over tls')).toEqual({ echoed: 'over tls' });
  });

  test('a server that says nothing at all times the hello out', async () => {
    const silent = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });

    try {
      const client = tcpClient(silent.port, { wire: 'native' });
      const began = Date.now();

      await expect(client.connect()).rejects.toThrow('did not answer the bunavel hello');
      expect(Date.now() - began).toBeGreaterThanOrEqual(900);
    } finally {
      silent.stop(true);
    }
  });

  test('a client of another version is dropped', async () => {
    const app = await start('TCP', { wire: 'native' });
    let closed!: () => void;
    const gone = new Promise<void>((resolve) => (closed = resolve));
    const socket = await Bun.connect({
      hostname: '127.0.0.1',
      port: app.port!,
      socket: { data() {}, close: () => closed() },
    });

    socket.write(Uint8Array.of(0, 0x42, 0x4e, 0x56, 9));
    await gone;
    expect(app.logs.warnings.some((w) => w.includes('Native wire version 9'))).toBe(true);
  });
});
