/**
 * gRPC wire compatibility with the reference implementation, both ways. Needs Node and
 * TEST_NEST_DIR, a directory where `@nestjs/common`, `/core`, `/microservices`,
 * `reflect-metadata`, `rxjs`, `@grpc/grpc-js` and `@grpc/proto-loader` are installed (see
 * test/microservices-interop.test.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Metadata } from '@grpc/grpc-js';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  GrpcContext,
  GrpcMethod,
  GrpcStreamMethod,
  RpcException,
  Transport,
  createClient,
  type ReplyStream,
} from 'bunavel/microservices';
import { captureLogs } from './fixtures/microservices-helpers';

const NEST_DIR = process.env.TEST_NEST_DIR;
const fixtures = join(import.meta.dir, 'fixtures', 'nest-microservices');
const protoPath = join(import.meta.dir, 'fixtures', 'grpc', 'hero.proto');
const nodeEnv = { ...process.env, NODE_PATH: NEST_DIR ? join(NEST_DIR, 'node_modules') : '' };

interface Hero {
  id: number;
  name: string;
}
type Call<T = Hero> = (input: unknown, metadata?: Metadata) => ReplyStream<T>;
type HeroService = Record<
  | 'findOne'
  | 'list'
  | 'sum'
  | 'chat'
  | 'fail'
  | 'failString'
  | 'crash'
  | 'unicode'
  | 'meta'
  | 'missing',
  Call
>;

@Controller()
class HeroMirror {
  @GrpcMethod('HeroService')
  findOne(data: { id: number }, ctx: GrpcContext) {
    ctx.sendMetadata({ 'x-served-by': 'heroes' });

    return { id: data.id, name: `hero-${data.id}` };
  }
  @GrpcMethod('HeroService')
  async *list(data: { id: number }) {
    for (let i = 0; i < data.id; i++) yield { id: i, name: 'n' };
  }
  @GrpcStreamMethod('HeroService')
  async sum(requests: AsyncIterable<{ id: number }>) {
    let id = 0;

    for await (const r of requests) id += r.id;

    return { id, name: 'sum' };
  }
  @GrpcStreamMethod('HeroService')
  async *chat(requests: AsyncIterable<{ id: number }>) {
    for await (const r of requests) yield { id: r.id * 2, name: 'echo' };
  }
  @GrpcMethod('HeroService')
  fail() {
    throw new RpcException({ code: 5, message: 'no such hero' });
  }
  @GrpcMethod('HeroService')
  crash() {
    throw new Error('secret');
  }
  @GrpcMethod('HeroService')
  failString() {
    throw new RpcException('plain');
  }
  @GrpcMethod('HeroService')
  unicode(hero: Hero) {
    return { id: hero.id, name: `${hero.name} ✓ 日本語 🚀` };
  }
  @GrpcMethod('HeroService')
  meta(data: { id: number }, ctx: GrpcContext) {
    return { id: data.id, name: String(ctx.getMetadata().get('x-tenant')[0] ?? '') };
  }
}
@Module({ controllers: [HeroMirror] })
class HeroModule {}

// grpc-js' own answer for a method of the service without a handler.
const missingMessage = 'The server does not implement the method Missing';
/** What both clients see for the same calls. */
const expected = {
  findOne: { ok: { id: 7, name: 'hero-7' } },
  list: { ok: [0, 1, 2] },
  sum: { ok: { id: 6, name: 'sum' } },
  chat: { ok: [2, 10] },
  fail: { err: { code: 5, message: 'no such hero' } },
  failString: { err: { code: 2, message: 'plain' } },
  crash: { err: { code: 2, message: 'Internal server error' } },
  unicode: { ok: { id: 1, name: 'héllo ✓ 日本語 🚀' } },
  meta: { ok: { id: 2, name: 'acme' } },
  missing: { err: { code: 12, message: missingMessage } },
  headers: ['heroes'],
  many: true,
};

const cleanup: Array<() => unknown> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const freePort = () => {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = s.port;

  s.stop(true);

  return port;
};

async function runNestClient(port: number): Promise<unknown> {
  const child = Bun.spawn(['node', join(fixtures, 'grpc-client.cjs'), String(port), protoPath], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  if (code !== 0) throw new Error(`Reference client failed (${code}): ${err}`);

  const line = out.split('\n').find((l) => l.startsWith('RESULT '));

  return JSON.parse(line!.slice('RESULT '.length));
}

async function startNestServer(port: number): Promise<void> {
  const child = Bun.spawn(['node', join(fixtures, 'grpc-server.cjs'), String(port), protoPath], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  cleanup.push(async () => {
    child.kill('SIGTERM');
    await child.exited;
  });
  const reader = child.stdout.getReader();
  let out = '';

  while (!out.includes('READY')) {
    const { value, done } = await reader.read();

    if (done)
      throw new Error(`Reference server exited: ${await new Response(child.stderr).text()}`);

    out += new TextDecoder().decode(value);
  }
}

async function runBunavelClient(port: number): Promise<unknown> {
  const client = createClient({
    transport: Transport.GRPC,
    options: { url: `127.0.0.1:${port}`, package: 'hero', protoPath },
  });

  cleanup.push(() => client.close());
  const heroes = client.getService<HeroService>('HeroService');
  const out: Record<string, unknown> = {};

  const settle = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: e instanceof RpcException ? e.getError() : String(e) };
    }
  };

  const ids = async (stream: ReplyStream<Hero>) => {
    const seen: number[] = [];

    for await (const h of stream) seen.push(h.id);

    return seen;
  };

  await settle('findOne', () => heroes.findOne({ id: 7 }).toPromise());
  await settle('list', () => ids(heroes.list({ id: 3 })));
  await settle('sum', () => heroes.sum([{ id: 1 }, { id: 2 }, { id: 3 }]).toPromise());
  await settle('chat', () => ids(heroes.chat([{ id: 1 }, { id: 5 }])));

  for (const name of ['fail', 'failString', 'crash'] as const)
    await settle(name, () => heroes[name]({ id: 1 }).toPromise());

  await settle('unicode', () => heroes.unicode({ id: 1, name: 'héllo' }).toPromise());
  const md = new Metadata();

  md.set('x-tenant', 'acme');
  await settle('meta', () => heroes.meta({ id: 2 }, md).toPromise());
  await settle('missing', () => heroes.missing({ id: 1 }).toPromise());
  const raw = client.getClientByServiceName<Record<string, Function>>('HeroService');

  out.headers = await new Promise((resolve) => {
    const call = raw.FindOne!.call(raw, { id: 1 }, () => {});

    call.on('metadata', (m: Metadata) => resolve(m.get('x-served-by')));
  });
  const many = await Promise.all(
    Array.from({ length: 200 }, (_, i) => heroes.findOne({ id: i }).toPromise()),
  );

  out.many = many.every((h, i) => h.id === i);

  return out;
}

describe.skipIf(!NEST_DIR)('gRPC interop with the reference implementation', () => {
  test('a reference client calls a bunavel server', async () => {
    const app = await Bunavel.createMicroservice(HeroModule, {
      transport: Transport.GRPC,
      options: { url: '127.0.0.1:0', package: 'hero', protoPath },
    });

    app.logger = captureLogs().logger;
    cleanup.push(() => app.close());
    await app.listen();
    expect(await runNestClient(app.port!)).toEqual(expected);
  });

  test('a bunavel client calls a reference server', async () => {
    const port = freePort();

    await startNestServer(port);
    expect(await runBunavelClient(port)).toEqual(expected);
  });
});
