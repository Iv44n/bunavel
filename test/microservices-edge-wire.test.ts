// Hostile input on the TCP wire: framing at every split, header garbage, size limits, broken
// text, packets that aren't requests, a lying server, a throwing logger and a half-closed peer.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  encodeFrame,
  FrameDecoder,
  FrameError,
  MessagePattern,
  RpcConnectionError,
  Transport,
} from 'bunavel/microservices';
import { closeEdge, frame, track, waitFor } from './fixtures/microservices-edge';
import { captureLogs, rawConnection } from './fixtures/microservices-helpers';

afterEach(closeEdge);

const enc = new TextEncoder();

/** Decode `chunks` with a fresh decoder. */
function decode(chunks: Uint8Array[], max = 1024): unknown[] {
  const out: unknown[] = [];
  const decoder = new FrameDecoder(max);

  for (const chunk of chunks) decoder.push(chunk, (m) => void out.push(m));

  return out;
}

describe('FrameDecoder', () => {
  // Multi-byte characters (2, 3 and 4 bytes), an escaped lone surrogate and a `#` in the body.
  const messages = [{ s: 'é#日🚀' }, { lone: '\ud800', n: -1 }, ['#', 12, null], 'x'];
  const bytes = enc.encode(messages.map((m) => encodeFrame(m)).join(''));

  test('three frames split into three reads at every pair of byte offsets', () => {
    for (let i = 0; i <= bytes.length; i++)
      for (let j = i; j <= bytes.length; j++) {
        const got = decode([bytes.subarray(0, i), bytes.subarray(i, j), bytes.subarray(j)]);

        if (JSON.stringify(got) !== JSON.stringify(messages))
          throw new Error(`split at ${i}/${j}: ${JSON.stringify(got)}`);
      }
  });

  test('a thousand frames in one read', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ i }));
    const chunk = enc.encode(many.map((m) => encodeFrame(m)).join(''));

    expect(decode([chunk], 64)).toEqual(many);
  });

  test('a frame of exactly maxLength decodes; maxLength + 1 is refused from its header alone', () => {
    const json = JSON.stringify({ s: 'a'.repeat(92) });

    expect(json.length).toBe(100);
    expect(decode([enc.encode(`100#${json}`)], 100)).toEqual([JSON.parse(json)]);
    // Refused before the body arrives: nothing is buffered for an oversized frame.
    expect(() => decode([enc.encode('101#')], 100)).toThrow('Frame of 101 characters exceeds 100');
  });

  test('bad length headers throw FrameError; leading zeros are accepted', () => {
    for (const bad of ['0#', '-5#{}', '+2#{}', ' 2#{}', '1.5#{}', '0x2#{}', '#{}', '２#{}'])
      expect(() => decode([enc.encode(bad)]), bad).toThrow(FrameError);

    // Past maxLength, however many digits (a 20-digit number is not a safe integer).
    expect(() => decode([enc.encode('99999999999999999999#{}')])).toThrow('exceeds');
    expect(decode([enc.encode('00002#{}')])).toEqual([{}]);
  });

  test('a missing `#` waits up to 32 header characters, then throws', () => {
    expect(decode([enc.encode('1'.repeat(32))])).toEqual([]);
    expect(() => decode([enc.encode('1'.repeat(33))])).toThrow('Corrupted length header');
    // Dribbled one byte per read, the 33rd byte trips it too.
    const decoder = new FrameDecoder(1024);

    for (let i = 0; i < 32; i++) decoder.push(enc.encode('7'), () => {});

    expect(() => decoder.push(enc.encode('7'), () => {})).toThrow('Corrupted length header');
  });

  test('invalid UTF-8 becomes U+FFFD and is counted as one character', () => {
    const head = enc.encode('9#{"a":"');
    const chunk = new Uint8Array([...head, 0xff, ...enc.encode('"}')]);

    expect(decode([chunk])).toEqual([{ a: '�' }]);
  });

  test('a 4-byte character split at each byte is counted as two UTF-16 code units', () => {
    const rocket = enc.encode(encodeFrame('🚀'));

    expect(new TextDecoder().decode(rocket.subarray(0, 2))).toBe('4#');

    for (let i = 2; i < rocket.length; i++)
      expect(decode([rocket.subarray(0, i), rocket.subarray(i)])).toEqual(['🚀']);
  });

  test('a length that ends inside a surrogate pair is invalid JSON, not a crash', () => {
    expect(() => decode([enc.encode('2#"🚀"')])).toThrow('Invalid JSON');
  });
});

let slowGate: Promise<void> = Promise.resolve();

@Controller()
class Wire {
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
  @MessagePattern('wait')
  async wait(data: unknown) {
    await slowGate;

    return data;
  }
}
@Module({ controllers: [Wire] })
class WireModule {}

async function server(options: Record<string, unknown> = {}, logger = captureLogs().logger) {
  const app = await Bunavel.createMicroservice(WireModule, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: 0, ...options },
  });

  app.logger = logger;
  track(app);
  await app.listen();

  return app.port!;
}

describe('TCP server against hostile packets', () => {
  test('JSON that is not a request is dropped, and the connection keeps serving', async () => {
    const logs = captureLogs();
    const port = await server({}, logs.logger);
    const conn = await rawConnection(port);

    for (const junk of ['12345', 'null', '[1,2]', '"pattern"', 'true', '{}'])
      conn.write(frame(junk));

    conn.write(frame({ pattern: 'echo', id: 'ok', data: 1 }));
    await waitFor(() => conn.frames.length === 1);
    expect(conn.frames).toEqual([{ response: 1, isDisposed: true, id: 'ok' }]);
    expect(conn.closed).toBe(false);
    expect(logs.warnings).toHaveLength(6);
    conn.end();
  });

  test('a frame of exactly maxBufferSize is served; one character more closes that connection', async () => {
    const port = await server({ maxBufferSize: 64 });
    const fits = { pattern: 'echo', id: 'a', data: '' };

    fits.data = 'x'.repeat(64 - JSON.stringify(fits).length);
    expect(JSON.stringify(fits).length).toBe(64);
    const ok = await rawConnection(port);

    ok.write(frame(fits));
    await waitFor(() => ok.frames.length === 1);
    const tooBig = await rawConnection(port);

    tooBig.write(frame({ ...fits, data: `${fits.data}x` }));
    await waitFor(() => tooBig.closed, 3000, 'the oversized frame to close the connection');
    ok.write(frame({ pattern: 'echo', id: 'b', data: 2 }));
    await waitFor(() => ok.frames.length === 2);
    expect(ok.closed).toBe(false);
    ok.end();
  });

  test('duplicate ids in flight are each answered', async () => {
    const port = await server();
    const conn = await rawConnection(port);

    conn.write(frame({ pattern: 'echo', id: 'same', data: 1 }));
    conn.write(frame({ pattern: 'echo', id: 'same', data: 2 }));
    await waitFor(() => conn.frames.length === 2);
    expect(conn.frames).toEqual([
      { response: 1, isDisposed: true, id: 'same' },
      { response: 2, isDisposed: true, id: 'same' },
    ]);
    conn.end();
  });

  test('a throwing logger is contained: the next frame on that connection is still served', async () => {
    const sink = {
      warn() {
        throw new Error('log sink down');
      },
      error() {
        throw new Error('log sink down');
      },
    };
    const port = await server({}, sink);
    const conn = await rawConnection(port);

    // Without a pattern, so the server logs a warning, then a real request in the same read.
    conn.write(frame({ nope: 1 }) + frame({ pattern: 'echo', id: 'after', data: 1 }));
    await waitFor(() => conn.frames.length === 1 || conn.closed);
    expect(conn.frames).toEqual([{ response: 1, isDisposed: true, id: 'after' }]);
    expect(conn.closed).toBe(false);
    conn.end();
  });

  test('a peer that half-closes after its request still gets the reply', async () => {
    const port = await server();
    let received = '';
    const socket = await Bun.connect({
      hostname: '127.0.0.1',
      port,
      allowHalfOpen: true,
      socket: {
        data(_s, chunk) {
          received += new TextDecoder().decode(chunk);
        },
      },
    });

    socket.write(frame({ pattern: 'echo', id: 'h', data: 'bye' }));
    socket.shutdown();
    await waitFor(() => received.length > 0);
    expect(received).toBe(frame({ response: 'bye', isDisposed: true, id: 'h' }));
    socket.end();
  });
});

describe('TCP client against a lying server', () => {
  /** A fake server answering every request with `respond(id)`. */
  function fake(respond: (id: string) => string) {
    const listener = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data(socket, chunk) {
          const text = new TextDecoder().decode(chunk);

          for (const m of text.matchAll(/"id":"([^"]+)"/g)) socket.write(respond(m[1]!));
        },
      },
    });

    track({ close: async () => listener.stop(true) });
    const client = track(
      createClient({
        transport: Transport.TCP,
        // The lying server speaks the 'nest' wire's framing.
        wire: 'nest',
        options: { host: '127.0.0.1', port: listener.port },
        timeout: 2000,
      }),
    );

    return client;
  }

  test('replies for unknown ids, numeric ids, non-objects and duplicates are ignored', async () => {
    const client = fake(
      (id) =>
        frame({ response: 'stranger', isDisposed: true, id: 'unknown' }) +
        frame({ response: 'numeric', isDisposed: true, id: 7 }) +
        frame('42') +
        frame('null') +
        frame({ response: 'mine', isDisposed: true, id }) +
        frame({ response: 'again', isDisposed: true, id }),
    );

    expect(await client.send('x', 1)).toBe('mine');
    expect(await client.send('x', 2)).toBe('mine');
  });

  test('a corrupt frame fails the request with RpcConnectionError; the next one reconnects', async () => {
    let calls = 0;
    const client = fake((id) =>
      ++calls === 1 ? 'garbage#' : frame({ response: 'fine', isDisposed: true, id }),
    );
    const error = await client.send('x', 1).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect((error as Error).message).toContain('Bad reply: Corrupted length header');
    expect(await client.send('x', 2)).toBe('fine');
  });
});
