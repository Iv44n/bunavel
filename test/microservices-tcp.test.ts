import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import {
  encodeFrame,
  EventPattern,
  FrameDecoder,
  FrameError,
  MessagePattern,
  RpcConnectionError,
  RpcTimeoutError,
} from 'bunavel/microservices';
import {
  closeAll,
  rawConnection,
  startTcp,
  tcpClient,
  until,
} from './fixtures/microservices-helpers';

afterEach(closeAll);

const caught = async (p: PromiseLike<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (error) {
    return error;
  }

  throw new Error('expected a rejection');
};

let slowStarted = 0;
const events: unknown[] = [];

@Controller()
class Echo {
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
  @MessagePattern('slow')
  async slow(ms: number) {
    slowStarted++;
    await Bun.sleep(ms);

    return `slept ${ms}`;
  }
  @MessagePattern('stream')
  async *stream(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern('fail')
  fail() {
    throw new Error('x');
  }
  @EventPattern('event')
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Echo] })
class EchoModule {}

describe('framing', () => {
  const decode = (chunks: Array<string | Uint8Array>, max = 1024) => {
    const out: unknown[] = [];
    const decoder = new FrameDecoder(max);
    const enc = new TextEncoder();

    for (const c of chunks)
      decoder.push(typeof c === 'string' ? enc.encode(c) : c, (m) => void out.push(m));

    return out;
  };

  test('encodes the length in characters, not bytes', () => {
    expect(encodeFrame({ a: 'é' })).toBe('9#{"a":"é"}');
    expect(encodeFrame('🚀')).toBe('4#"🚀"');
  });

  test('split, coalesced and byte-by-byte input', () => {
    const two = encodeFrame({ n: 1 }) + encodeFrame({ n: 2 });

    expect(decode([two])).toEqual([{ n: 1 }, { n: 2 }]);
    expect(decode([two.slice(0, 3), two.slice(3, 11), two.slice(11)])).toEqual([
      { n: 1 },
      { n: 2 },
    ]);
    expect(decode(two.split(''))).toEqual([{ n: 1 }, { n: 2 }]);
  });

  test('a multi-byte character split across reads', () => {
    const bytes = new TextEncoder().encode(encodeFrame({ s: '日本🚀é' }));
    const chunks = Array.from(bytes, (b) => new Uint8Array([b]));

    expect(decode(chunks)).toEqual([{ s: '日本🚀é' }]);
  });

  test('malformed frames throw FrameError', () => {
    expect(() => decode(['abc#{}'])).toThrow(FrameError);
    expect(() => decode(['-1#{}'])).toThrow(FrameError);
    expect(() => decode(['4#{x:1'])).toThrow('Invalid JSON');
    expect(() => decode(['9999#'], 100)).toThrow('exceeds');
    expect(() => decode(['1'.repeat(40)])).toThrow('Corrupted length header');
  });
});

describe('wire format (packets)', () => {
  test('a reply is { response, isDisposed: true, id }', async () => {
    const { port } = await startTcp(EchoModule);
    const conn = await rawConnection(port);

    conn.write(encodeFrame({ pattern: 'echo', data: { x: 1 }, id: 'abc' }));
    await until(() => conn.frames.length === 1);
    expect(conn.frames[0]).toStrictEqual({ response: { x: 1 }, isDisposed: true, id: 'abc' });
    expect(JSON.stringify(conn.frames[0])).toBe(
      '{"response":{"x":1},"isDisposed":true,"id":"abc"}',
    );
    conn.end();
  });

  test('an error, a missing handler, a stream, and a numeric id', async () => {
    const { port } = await startTcp(EchoModule);
    const conn = await rawConnection(port);

    conn.write(encodeFrame({ pattern: 'fail', data: null, id: 1 }));
    await until(() => conn.frames.length === 1);
    expect(conn.frames[0]).toStrictEqual({
      err: { status: 'error', message: 'Internal server error' },
      isDisposed: true,
      id: 1,
    });
    conn.write(encodeFrame({ pattern: 'nope', data: null, id: '2' }));
    await until(() => conn.frames.length === 2);
    expect(conn.frames[1]).toStrictEqual({
      id: '2',
      status: 'error',
      err: 'There is no matching message handler defined in the remote service.',
    });
    conn.write(encodeFrame({ pattern: 'stream', data: 2, id: '3' }));
    await until(() => conn.frames.length === 5);
    expect(conn.frames.slice(2)).toStrictEqual([
      { response: 0, id: '3' },
      { response: 1, id: '3' },
      { isDisposed: true, id: '3' },
    ]);
    conn.end();
  });

  test('an object pattern arrives as its route string and still matches', async () => {
    @Controller()
    class C {
      @MessagePattern({ cmd: 'sum', v: 2 })
      sum(data: number[]) {
        return data[0]! + data[1]!;
      }
    }
    @Module({ controllers: [C] })
    class M {}
    const { port } = await startTcp(M);
    const conn = await rawConnection(port);

    // Clients send the route string; keys in another order still route.
    conn.write(encodeFrame({ pattern: '{"v":2,"cmd":"sum"}', data: [1, 2], id: 'a' }));
    conn.write(encodeFrame({ pattern: { cmd: 'sum', v: 2 }, data: [3, 4], id: 'b' }));
    await until(() => conn.frames.length === 2);
    expect(conn.frames).toEqual([
      { response: 3, isDisposed: true, id: 'a' },
      { response: 7, isDisposed: true, id: 'b' },
    ]);
    conn.end();
  });

  test('frames coalesced in one write, and one frame split over many writes', async () => {
    const { port } = await startTcp(EchoModule);
    const conn = await rawConnection(port);

    conn.write(
      encodeFrame({ pattern: 'echo', data: 1, id: 'a' }) +
        encodeFrame({ pattern: 'echo', data: 2, id: 'b' }),
    );
    const bytes = new TextEncoder().encode(
      encodeFrame({ pattern: 'echo', data: 'ünï🚀', id: 'c' }),
    );

    for (let i = 0; i < bytes.length; i += 3) {
      conn.write(bytes.subarray(i, i + 3));
      await Bun.sleep(1);
    }

    await until(() => conn.frames.length === 3);
    expect(conn.frames.map((f) => (f as { response: unknown }).response)).toEqual([1, 2, 'ünï🚀']);
    conn.end();
  });

  test('a malformed frame closes that connection only; the server keeps serving', async () => {
    const { port, logs } = await startTcp(EchoModule);

    for (const bad of ['xx#{}', '5#{nope', `${'9'.repeat(12)}#`]) {
      const conn = await rawConnection(port);

      conn.write(bad);
      await until(() => conn.closed);
    }

    expect(logs.warnings.length).toBe(3);
    expect(await tcpClient(port).send('echo', 'still up')).toBe('still up');
  });

  test('packets without a pattern or with a bad id are dropped', async () => {
    const { port, logs } = await startTcp(EchoModule);
    const conn = await rawConnection(port);

    conn.write(encodeFrame({ data: 1, id: 'a' }));
    conn.write(encodeFrame({ pattern: 'echo', data: 1, id: 'x'.repeat(300) }));
    conn.write(encodeFrame({ pattern: 'echo', data: 1, id: 'ok' }));
    await until(() => conn.frames.length === 1);
    expect(conn.frames).toEqual([{ response: 1, isDisposed: true, id: 'ok' }]);
    expect(logs.warnings.length).toBe(2);
    conn.end();
  });
});

describe('client', () => {
  test('1000 parallel sends on one connection', async () => {
    const { port } = await startTcp(EchoModule);
    const client = tcpClient(port);
    const replies = await Promise.all(
      Array.from({ length: 1000 }, (_, i) => client.send<number>('echo', i).toPromise()),
    );

    expect(replies).toEqual(Array.from({ length: 1000 }, (_, i) => i));
  });

  test('large and unicode payloads round-trip', async () => {
    const { port } = await startTcp(EchoModule);
    const client = tcpClient(port);
    const big = {
      text: 'x'.repeat(5 * 1024 * 1024),
      list: Array.from({ length: 10_000 }, (_, i) => i),
    };

    expect(await client.send('echo', big)).toEqual(big);
    const unicode = { s: 'héllo ✓ 日本語 🚀 \u0000 "quoted" \\ back', emoji: '👩‍👩‍👧' };

    expect(await client.send('echo', unicode)).toEqual(unicode);
  });

  test('timeouts: the client default, per call, and an AbortSignal', async () => {
    const { port } = await startTcp(EchoModule);
    const client = tcpClient(port, 50);
    const error = await caught(client.send('slow', 500));

    expect(error).toBeInstanceOf(RpcTimeoutError);
    expect((error as RpcTimeoutError).message).toBe('No reply to "slow" within 50ms');
    expect(await client.send('slow', 80, { timeout: 1000 })).toBe('slept 80');
    const controller = new AbortController();
    const pending = client.send('slow', 500, { signal: controller.signal, timeout: 0 }).toPromise();

    controller.abort(new Error('cancelled'));
    expect(((await caught(pending)) as Error).message).toBe('cancelled');
  });

  test('connecting to nothing fails with RpcConnectionError', async () => {
    const client = tcpClient(1);

    expect(await caught(client.send('echo', 1))).toBeInstanceOf(RpcConnectionError);
    expect(await caught(client.connect())).toBeInstanceOf(RpcConnectionError);
    expect(await caught(client.emit('event', 1))).toBeInstanceOf(RpcConnectionError);
  });

  test('a dropped connection fails requests in flight; the next send reconnects', async () => {
    const first = await startTcp(EchoModule);
    const client = tcpClient(first.port);

    expect(await client.send('echo', 1)).toBe(1);
    expect(client.connected).toBe(true);
    slowStarted = 0;
    const inflight = client.send('slow', 2000).toPromise();

    await until(() => slowStarted === 1);
    // Kill the server's connections without waiting.
    first.app.transport.close();
    const error = await caught(inflight);

    expect(error).toBeInstanceOf(RpcConnectionError);
    await until(() => !client.connected);
    // A new server on the same port: the client reconnects on demand.
    await startTcp(EchoModule, undefined, first.port);
    expect(await client.send('echo', 2)).toBe(2);
    expect(client.connected).toBe(true);
  });

  test('emit() resolves once the event is written', async () => {
    events.length = 0;
    const { port } = await startTcp(EchoModule);
    const client = tcpClient(port);

    await client.emit('event', { n: 1 });
    await until(() => events.length === 1);
    expect(events).toEqual([{ n: 1 }]);
  });
});

describe('graceful shutdown', () => {
  test('close() lets handlers in flight finish and reply, refuses new connections', async () => {
    const { app, port } = await startTcp(EchoModule);
    const client = tcpClient(port);

    expect(await client.send('echo', 'warm')).toBe('warm');
    slowStarted = 0;
    const slow = client.send('slow', 150).toPromise();

    await until(() => slowStarted === 1);
    const closing = app.close();

    await Bun.sleep(20);
    // No new connections while draining.
    expect(await caught(tcpClient(port).send('echo', 1))).toBeInstanceOf(RpcConnectionError);
    // A request on the open connection is told the server is going away.
    const late = (await caught(client.send('echo', 'late'))) as { getError(): unknown };

    expect(late.getError()).toEqual({
      status: 'error',
      message: 'The remote service is shutting down',
    });
    expect(await slow).toBe('slept 150');
    await closing;
  });

  test('drainTimeout bounds the wait, then connections close', async () => {
    const { Bunavel } = await import('bunavel');
    const { Transport } = await import('bunavel/microservices');
    const app = await Bunavel.createMicroservice(EchoModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      drainTimeout: 300,
    });
    const warnings: string[] = [];

    app.logger = { error: () => {}, warn: (m) => warnings.push(m) };
    await app.listen();
    const client = tcpClient(app.port!);

    slowStarted = 0;
    const slow = client.send('slow', 3000).toPromise();

    await until(() => slowStarted === 1);
    const started = Date.now();

    await app.close();
    // Once: the transport and the shutdown hooks share one drain.
    const took = Date.now() - started;

    expect(took).toBeGreaterThanOrEqual(280);
    expect(took).toBeLessThan(550);
    expect(warnings.filter((w) => w.includes('still running after 300ms'))).toHaveLength(1);
    expect(await caught(slow)).toBeInstanceOf(RpcConnectionError);
  });

  test('beforeApplicationShutdown hooks still see the server draining before providers close', async () => {
    const order: string[] = [];

    @Controller()
    class Work {
      @MessagePattern('work')
      async work() {
        await Bun.sleep(50);
        order.push('handler done');

        return 'done';
      }
      onApplicationShutdown() {
        order.push('controller shutdown');
      }
    }
    @Module({ controllers: [Work] })
    class M {}
    const { app, port } = await startTcp(M);
    const pending = tcpClient(port).send('work', null).toPromise();

    await Bun.sleep(10);
    await app.close();
    expect(await pending).toBe('done');
    expect(order).toEqual(['handler done', 'controller shutdown']);
  });
});
