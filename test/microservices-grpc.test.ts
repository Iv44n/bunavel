/**
 * The gRPC transport: grpc-js on Bun's node:http2, server and client in this process.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Metadata } from '@grpc/grpc-js';
import { Controller, Module, UseGuards, type CanActivate } from 'bunavel';
import {
  GrpcContext,
  GrpcMethod,
  GrpcStreamCall,
  GrpcStreamMethod,
  RpcException,
  type GrpcServerCall,
  type GrpcTransportOptions,
  type ReplyStream,
  type RpcContext,
} from 'bunavel/microservices';
import {
  closeOpened,
  errorOf,
  grpcClient,
  grpcError,
  heroProto,
  nestedProto,
  startGrpc,
} from './fixtures/grpc-helpers';

interface Hero {
  id: number;
  name: string;
}
interface HeroService {
  findOne(req: { id: number }, metadata?: Metadata, options?: object): ReplyStream<Hero>;
  list(req: { id: number }): ReplyStream<Hero>;
  sum(reqs: AsyncIterable<{ id: number }> | Iterable<{ id: number }>): ReplyStream<Hero>;
  chat(reqs: AsyncIterable<{ id: number }> | Iterable<{ id: number }>): ReplyStream<Hero>;
  fail(req: { id: number }): ReplyStream<Hero>;
  crash(req: { id: number }): ReplyStream<Hero>;
  failString(req: { id: number }): ReplyStream<Hero>;
  unicode(req: Hero): ReplyStream<Hero>;
  meta(req: { id: number }, metadata?: Metadata): ReplyStream<Hero>;
  missing(req: { id: number }): ReplyStream<Hero>;
}

class DenyOdd implements CanActivate<RpcContext> {
  canActivate(ctx: RpcContext) {
    return ((ctx.data as { id: number }).id ?? 0) % 2 === 0;
  }
}

@Controller()
class Heroes {
  @GrpcMethod('HeroService', 'FindOne')
  findOne(data: { id: number }, ctx: GrpcContext) {
    ctx.sendMetadata({ 'x-served-by': 'heroes' });

    return { id: data.id, name: `hero-${data.id}` };
  }
  @GrpcMethod('HeroService', 'List')
  async *list(data: { id: number }) {
    for (let i = 0; i < data.id; i++) {
      yield { id: i, name: 'n' };
      await Bun.sleep(1);
    }
  }
  @GrpcStreamMethod('HeroService', 'Sum')
  async sum(requests: AsyncIterable<{ id: number }>) {
    let total = 0;

    for await (const r of requests) total += r.id;

    return { id: total, name: 'sum' };
  }
  @GrpcStreamMethod('HeroService', 'Chat')
  async *chat(requests: AsyncIterable<{ id: number }>) {
    for await (const r of requests) yield { id: r.id * 2, name: 'echo' };
  }
  @GrpcMethod('HeroService')
  fail() {
    throw new RpcException({ code: 5, message: 'no such hero' });
  }
  @GrpcMethod('HeroService')
  crash(data: { id: number }) {
    if (data.id === 2) {
      const trailers = new Metadata();

      trailers.set('x-reason', 'gone');
      throw new RpcException({ code: 9, details: 'precondition', metadata: trailers });
    }

    if (data.id === 3) return undefined;

    if (data.id === 4) return (async function* () {})();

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
  @UseGuards(DenyOdd)
  meta(data: { id: number }, ctx: GrpcContext) {
    const tenant = String(ctx.getMetadata().get('x-tenant')[0] ?? '');
    // The text entries with one value: a binary one is left out (a repeated one arrives
    // joined, `a, b`).
    const map = ctx.getMetadataMap();

    return {
      id: data.id,
      name: `${tenant}|${map['x-tenant']}|${Object.keys(map).sort().join(',')}`,
    };
  }
}

@Controller()
class RawService {
  @GrpcStreamCall()
  sum(call: GrpcServerCall, ctx: GrpcContext) {
    let total = 0;

    call.on('data', (r: never) => (total += (r as { id: number }).id));
    call.on('end', () => ctx.getCallback()!(null, { id: total, name: 'raw' }));
  }
  @GrpcStreamCall()
  chat(call: GrpcServerCall) {
    const duplex = call as GrpcServerCall & { write(v: unknown): boolean; end(): void };

    call.on('data', (r: never) =>
      duplex.write({ id: (r as { id: number }).id + 100, name: 'raw' }),
    );
    call.on('end', () => duplex.end());
  }
}

@Controller()
class Stock {
  @GrpcMethod('acme.inventory.v1.Stock', 'Count')
  count(item: { sku: string }) {
    return { sku: item.sku, count: item.sku.length };
  }
}

@Module({ controllers: [Heroes, RawService, Stock] })
class HeroModule {}

afterEach(closeOpened);

const heroOptions = (extra: Partial<GrpcTransportOptions> = {}): GrpcTransportOptions => ({
  package: ['hero', 'acme.inventory.v1'],
  protoPath: [heroProto, nestedProto],
  ...extra,
});

const startHeroes = () => startGrpc(HeroModule, heroOptions());
const heroClient = (url: string, timeout?: number) => grpcClient(heroOptions({ url }), timeout);

describe('gRPC transport', () => {
  test('unary, server streaming, client streaming and bidirectional calls', async () => {
    const { url } = await startHeroes();
    const heroes = heroClient(url).getService<HeroService>('HeroService');

    expect(await heroes.findOne({ id: 7 })).toEqual({ id: 7, name: 'hero-7' });
    const listed: number[] = [];

    for await (const h of heroes.list({ id: 3 })) listed.push(h.id);

    expect(listed).toEqual([0, 1, 2]);
    expect(await heroes.sum([{ id: 1 }, { id: 2 }, { id: 3 }])).toEqual({ id: 6, name: 'sum' });

    async function* source() {
      for (const id of [1, 5]) {
        await Bun.sleep(1);
        yield { id };
      }
    }

    const chatted: number[] = [];

    for await (const h of heroes.chat(source())) chatted.push(h.id);

    expect(chatted).toEqual([2, 10]);
    expect(await heroes.unicode({ id: 1, name: 'héllo' })).toEqual({
      id: 1,
      name: 'héllo ✓ 日本語 🚀',
    });
    // The proto's own method names work too.
    const raw = heroes as unknown as Record<string, (r: object) => ReplyStream<Hero>>;

    expect(await raw.FindOne!({ id: 2 })).toEqual({ id: 2, name: 'hero-2' });
  });

  test('status codes: an RpcException { code, message }, a string, an internal error, no handler', async () => {
    const { logs, url } = await startHeroes();
    const heroes = heroClient(url).getService<HeroService>('HeroService');

    expect(await grpcError(heroes.fail({ id: 1 }))).toEqual({ code: 5, message: 'no such hero' });
    expect(await grpcError(heroes.failString({ id: 1 }))).toEqual({ code: 2, message: 'plain' });
    expect(await grpcError(heroes.crash({ id: 1 }))).toEqual({
      code: 2,
      message: 'Internal server error',
    });
    // An error that isn't an RpcException is logged, and its message isn't sent.
    expect(logs.errors.length).toBe(1);
    // `details` is the status message, `metadata` the trailers.
    const failed = (await errorOf(heroes.crash({ id: 2 }))) as RpcException;

    expect(failed.getError()).toEqual({ code: 9, message: 'precondition' });
    const trailers = (failed.getError() as { metadata: Metadata }).metadata;

    expect(trailers.get('x-reason')).toEqual(['gone']);
    // A unary handler that returns nothing, or whose stream is empty, answers INTERNAL.
    expect(await grpcError(heroes.crash({ id: 3 }))).toEqual({
      code: 13,
      message: 'The handler emitted a null response',
    });
    expect(await grpcError(heroes.crash({ id: 4 }))).toEqual({
      code: 13,
      message: 'The handler completed without emitting a response',
    });
    // A method of the proto without a handler.
    const missing = (await grpcError(heroes.missing({ id: 1 }))) as { code: number };

    expect(missing.code).toBe(12);
  });

  test('metadata both ways, and guards on gRPC handlers', async () => {
    const { url } = await startHeroes();
    const client = heroClient(url);
    const heroes = client.getService<HeroService>('HeroService');
    const md = new Metadata();

    md.set('x-tenant', 'acme');
    md.add('x-twice', 'a');
    md.add('x-twice', 'b');
    md.set('x-raw-bin', Buffer.from([1, 2]));
    const name = 'acme|acme|user-agent,x-tenant,x-twice';

    expect(await heroes.meta({ id: 2 }, md)).toEqual({ id: 2, name });
    // A request left out is the empty message: the metadata keeps its place.
    expect(await heroes.meta(undefined as never, md)).toEqual({ name } as Hero);
    expect(await grpcError(heroes.meta({ id: 3 }, md))).toEqual({
      code: 2,
      message: 'Forbidden resource',
    });
    // Response metadata, through grpc-js' own client.
    const raw = client.getClientByServiceName<Record<string, Function>>('HeroService');
    const headers = await new Promise<Metadata>((resolve) => {
      const call = raw.FindOne!.call(raw, { id: 1 }, () => {});

      call.on('metadata', resolve);
    });

    expect(headers.get('x-served-by')).toEqual(['heroes']);
  });

  test('GrpcStreamCall handlers get the call itself', async () => {
    const { url } = await startHeroes();
    const rawService = heroClient(url).getService<HeroService>('RawService');

    expect(await rawService.sum([{ id: 4 }, { id: 5 }])).toEqual({ id: 9, name: 'raw' });
    const got: number[] = [];

    for await (const h of rawService.chat([{ id: 1 }, { id: 2 }])) got.push(h.id);

    expect(got).toEqual([101, 102]);
  });

  test('nested packages, full service names, and @GrpcMethod() defaults', async () => {
    @Controller()
    class HeroService {
      @GrpcMethod()
      findOne(data: { id: number }) {
        return { id: data.id, name: 'by-default' };
      }
      // The proto method's camelCase name works too.
      @GrpcMethod('HeroService', 'unicode')
      unicode(hero: Hero) {
        return { id: hero.id, name: 'camel' };
      }
      @GrpcMethod('HeroService', 'Nope')
      nope() {
        return {};
      }
    }
    @Module({ controllers: [HeroService] })
    class DefaultsModule {}
    const { url: defaultsUrl, logs } = await startGrpc(DefaultsModule, heroOptions());

    // A handler no proto method has is named in a warning.
    expect(logs.warnings).toEqual([
      'gRPC: no method of the proto packages matches the handler of HeroService.Nope (no_stream); check its service and method names',
    ]);
    const client = heroClient(defaultsUrl);
    const byFullName = client.getService<HeroService>('hero.HeroService');

    expect(await byFullName.findOne({ id: 1 })).toEqual({ id: 1, name: 'by-default' });
    expect(await byFullName.unicode({ id: 2, name: '' })).toEqual({ id: 2, name: 'camel' });
    const { url } = await startHeroes();
    const stock = heroClient(url).getService<{
      count(i: { sku: string }): ReplyStream<{ sku: string; count: number }>;
    }>('acme.inventory.v1.Stock');

    expect(await stock.count({ sku: 'abcd' })).toEqual({ sku: 'abcd', count: 4 });
    expect(() => client.getService('Nope')).toThrow('no service "Nope"');
  });
});
