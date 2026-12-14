import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import {
  RpcException,
  createClient,
  type ClientGrpc,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { Test, type TestingModule, request } from 'bunavel/testing';
import type { HeroServiceClient } from '../src/api/interfaces/hero-service.interface';
import { AppModule } from '../src/app.module';
import { heroClientOptions, heroServerOptions } from '../src/config/hero-transport';
import { HeroesModule } from '../src/heroes/heroes.module';

let service: MicroserviceApplication | undefined;
let app: TestingModule | undefined;
const previousUrl = process.env.HERO_GRPC_URL;

beforeAll(async () => {
  // The gRPC service on 127.0.0.1 and a free port, then the HTTP app pointed at it.
  process.env.HERO_GRPC_URL = '127.0.0.1:0';
  service = await Bunavel.createMicroservice(HeroesModule, heroServerOptions());
  await service.listen();
  process.env.HERO_GRPC_URL = `127.0.0.1:${service.port}`;

  app = await Test.createTestingModule(AppModule).compile();
});

afterAll(async () => {
  await app?.close();
  await service?.close();

  if (previousUrl === undefined) delete process.env.HERO_GRPC_URL;
  else process.env.HERO_GRPC_URL = previousUrl;
});

describe('the HTTP API over gRPC', () => {
  test('a unary call', async () => {
    expect(await request(app!).get('/heroes/2').expect(200).json()).toEqual({
      id: 2,
      name: 'Grace',
      power: 'compilation',
    });
  });

  test('NOT_FOUND from the service answers 404', async () => {
    expect(await request(app!).get('/heroes/9').expect(404).json()).toEqual({
      statusCode: 404,
      message: 'Hero 9 not found',
    });
  });

  test('a server-streamed reply, collected', async () => {
    const heroes = await request(app!)
      .get('/heroes?limit=2')
      .expect(200)
      .json<{ name: string }[]>();

    expect(heroes.map((h) => h.name)).toEqual(['Ada', 'Grace']);
    expect(await request(app!).get('/heroes').expect(200).json()).toHaveLength(3);
  });

  test('a bidirectional stream', async () => {
    expect(
      await request(app!)
        .post('/heroes/shout')
        .send({ lines: ['hello', 'world'] })
        .expect(200)
        .json(),
    ).toEqual({ lines: ['HELLO!', 'WORLD!'] });
  });
});

describe('a ClientGrpc outside dependency injection', () => {
  test('iterates a server stream as the service writes it', async () => {
    const client = createClient(heroClientOptions()) as ClientGrpc;
    const heroes = client.getService<HeroServiceClient>('HeroService');
    const names: string[] = [];

    try {
      for await (const hero of heroes.list({ limit: 0 })) {
        names.push(hero.name);

        if (names.length === 2) break; // breaking out cancels the call
      }

      expect(names).toEqual(['Ada', 'Grace']);

      const error = await Promise.resolve(heroes.findOne({ id: 42 })).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RpcException);
      expect((error as RpcException).getError()).toEqual({
        code: 5,
        message: 'Hero 42 not found',
      });
    } finally {
      await client.close();
    }
  });
});

describe('when the service is down', () => {
  test('UNAVAILABLE answers 503, without the internal address', async () => {
    const url = process.env.HERO_GRPC_URL;

    process.env.HERO_GRPC_URL = '127.0.0.1:1'; // nothing listens there

    const down = await Test.createTestingModule(AppModule).compile();

    process.env.HERO_GRPC_URL = url;
    expect(await request(down).get('/heroes/1').expect(503).json()).toEqual({
      statusCode: 503,
      message: 'The hero service is unavailable',
    });
    await down.close();
  });
});
