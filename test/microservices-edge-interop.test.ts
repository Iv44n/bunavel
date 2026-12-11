/**
 * The same hostile TCP input sent to a bunavel server and to the reference implementation
 * (the package installed in TEST_NEST_DIR) with the same handlers: replies, and whether the connection survives, must match
 * frame for frame. Needs Node and TEST_NEST_DIR (see test/microservices-interop.test.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Bunavel, Controller, Module } from 'bunavel';
import { MessagePattern, RpcException, Transport } from 'bunavel/microservices';
import { closeEdge, frame, freePort, track, waitFor } from './fixtures/microservices-edge';
import { captureLogs, rawConnection } from './fixtures/microservices-helpers';

afterEach(closeEdge);

const NEST_DIR = process.env.TEST_NEST_DIR;
const nodeEnv = { ...process.env, NODE_PATH: NEST_DIR ? join(NEST_DIR, 'node_modules') : '' };

@Controller()
class Edge {
  @MessagePattern('echo') echo(d: unknown) {
    return d;
  }
  @MessagePattern('1e3') e3() {
    return 'e3';
  }
  @MessagePattern('{"q":1,"p":2}') unsorted() {
    return 'unsorted';
  }
  @MessagePattern({ cmd: 'k', b: 1, a: 2 }) keyed(d: unknown) {
    return { keyed: d };
  }
  @MessagePattern({ z: { y: 1, x: [2, { b: 1, a: 0 }] }, a: 'n' } as never) nested() {
    return 'nested';
  }
  @MessagePattern({ é: 1, b: 2, Z: 3, a: 4, 日: 5 }) uni() {
    return 'uni';
  }
  @MessagePattern('tNull') tNull() {
    throw null;
  }
  @MessagePattern('tNum') tNum() {
    throw 42;
  }
  @MessagePattern('tSym') tSym() {
    throw Symbol('s');
  }
  @MessagePattern('tCyclic') tCyclic() {
    const e = new Error('c') as Error & { self?: unknown };

    e.self = e;
    throw e;
  }
  @MessagePattern('rpcCyclic') rpcCyclic() {
    const o: Record<string, unknown> = { a: 1 };

    o.self = o;
    throw new RpcException(o);
  }
  @MessagePattern('rpcEmpty') rpcEmpty() {
    throw new RpcException('');
  }
  @MessagePattern('empty') async *empty() {}
  // oxlint-disable-next-line require-yield -- a stream that fails before its first item
  @MessagePattern('errFirst') async *errFirst() {
    throw new RpcException('first');
  }
  @MessagePattern('errMid') async *errMid() {
    yield 1;
    yield 2;
    throw new RpcException('mid');
  }
  @MessagePattern('undef') undef() {
    return undefined;
  }
  @MessagePattern('bigint') bigint() {
    return 1n;
  }
}
@Module({ controllers: [Edge] })
class EdgeModule {}

const enc = new TextEncoder();
const PROBES: Record<string, string | Uint8Array> = {
  jsonishPattern: frame({ pattern: '1e3', id: 'a' }),
  // An object pattern whose JSON, keys unsorted, is a handler's string pattern.
  objectAsString: frame({ pattern: { q: 1, p: 2 }, id: 'os' }),
  objectAsStringSorted: frame({ pattern: { p: 2, q: 1 }, id: 'oss' }),
  nullId: frame({ pattern: 'echo', id: null, data: 1 }),
  numericId: frame({ pattern: 'echo', id: 5, data: 1 }),
  longId: frame({ pattern: 'echo', id: 'x'.repeat(300), data: 1 }),
  objectId: frame({ pattern: 'echo', id: { a: 1 }, data: 1 }),
  emptyId: frame({ pattern: 'echo', id: '', data: 1 }),
  duplicateIds:
    frame({ pattern: 'echo', id: 'd', data: 1 }) + frame({ pattern: 'echo', id: 'd', data: 2 }),
  number: frame('12345'),
  array: frame('[1,2]'),
  zeroLength: '0#',
  negative: '-5#{}',
  letters: 'abc#{}',
  hugeLength: '99999999999999999999#{}',
  leadingZeros: '00002#{}',
  noHash: '1'.repeat(40),
  keyOrderString: frame({ pattern: '{"a":2,"cmd":"k","b":1}', id: 'k1', data: 1 }),
  keyOrderObject: frame({ pattern: { b: 1, cmd: 'k', a: 2 }, id: 'k2', data: 1 }),
  nested: frame({ pattern: { a: 'n', z: { x: [2, { a: 0, b: 1 }], y: 1 } }, id: 'n1' }),
  unicodeKeys: frame({ pattern: { b: 2, 日: 5, a: 4, é: 1, Z: 3 }, id: 'u1' }),
  protoData: frame(
    '{"pattern":"echo","id":"p","data":{"__proto__":{"polluted":1},"constructor":{"prototype":{"x":1}}}}',
  ),
  protoPattern: frame('{"pattern":{"__proto__":{"x":1},"cmd":"k","b":1,"a":2},"id":"pp"}'),
  loneSurrogate: frame({ pattern: 'echo', id: 'l', data: '\ud800x' }),
  invalidUtf8: new Uint8Array([
    ...enc.encode('39#{"pattern":"echo","id":"b","data":"'),
    0xff,
    0xfe,
    ...enc.encode('"}'),
  ]),
  throwNull: frame({ pattern: 'tNull', id: '1' }),
  throwNumber: frame({ pattern: 'tNum', id: '1' }),
  throwSymbol: frame({ pattern: 'tSym', id: '1' }),
  throwCyclic: frame({ pattern: 'tCyclic', id: '1' }),
  rpcCyclic: frame({ pattern: 'rpcCyclic', id: '1' }),
  rpcEmptyString: frame({ pattern: 'rpcEmpty', id: '1' }),
  emptyStream: frame({ pattern: 'empty', id: '1' }),
  streamFailsFirst: frame({ pattern: 'errFirst', id: '1' }),
  streamFailsMidway: frame({ pattern: 'errMid', id: '1' }),
  undefinedReply: frame({ pattern: 'undef', id: '1' }),
  bigintReply: frame({ pattern: 'bigint', id: '1' }),
  emptyPattern: frame({ pattern: '', id: '1' }),
  numberPattern: frame({ pattern: 1, id: '1' }),
  nullPattern: frame({ pattern: null, id: '1' }),
};
const SENTINEL = { pattern: 'echo', id: 'sentinel', data: 'sentinel' };

/** Send `input`, then a sentinel request; what came back before it, and if the connection lived. */
async function probe(port: number, input: string | Uint8Array) {
  const conn = await rawConnection(port);

  conn.write(input);
  conn.write(frame(SENTINEL));
  const answered = () =>
    conn.frames.some((f) => (f as { id?: unknown }).id === 'sentinel') || conn.closed;

  await waitFor(answered, 3000, 'the sentinel reply or a closed connection');
  conn.end();
  const frames = conn.frames.filter((f) => (f as { id?: unknown }).id !== 'sentinel');

  return { frames, survived: frames.length < conn.frames.length };
}

async function startNest(port: number) {
  const script = join(import.meta.dir, 'fixtures', 'nest-microservices', 'edge-server.cjs');
  const child = Bun.spawn(['node', script, String(port)], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  track({
    close: async () => {
      child.kill('SIGTERM');
      await child.exited;
    },
  });
  const reader = child.stdout.getReader();
  let out = '';

  while (!out.includes('READY')) {
    const { value, done } = await reader.read();

    if (done)
      throw new Error(`The reference server exited: ${await new Response(child.stderr).text()}`);

    out += new TextDecoder().decode(value);
  }
}

describe.skipIf(!NEST_DIR)(
  'hostile TCP input: bunavel and the reference server answer alike',
  () => {
    test('every probe gets the same replies, and the connection lives or dies alike', async () => {
      const nestPort = freePort();

      await startNest(nestPort);
      const app = await Bunavel.createMicroservice(EdgeModule, {
        transport: Transport.TCP,
        wire: 'nest',
        options: { host: '127.0.0.1', port: 0 },
      });

      app.logger = captureLogs().logger;
      track(app);
      await app.listen();
      const ours: Record<string, unknown> = {};
      const nest: Record<string, unknown> = {};

      for (const [name, input] of Object.entries(PROBES)) {
        ours[name] = await probe(app.port!, input);
        nest[name] = await probe(nestPort, input);
      }

      expect(ours).toEqual(nest);
    }, 30_000);
  },
);
