import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import type { MicroserviceApplication } from 'bunavel/microservices';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatsModule } from '../src/cats/cats.module';
import type { Cat } from '../src/cats/interfaces/cat.interface';
import { catsServerOptions } from '../src/config/cats-transport';

let service: MicroserviceApplication | undefined;
let app: TestingModule;
const previousEnv = { host: process.env.CATS_HOST, port: process.env.CATS_PORT };

function restore(name: 'CATS_HOST' | 'CATS_PORT', value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(async () => {
  // The cats service on 127.0.0.1 and a free port, then the HTTP app pointed at it.
  process.env.CATS_HOST = '127.0.0.1';
  process.env.CATS_PORT = '0';
  service = await Bunavel.createMicroservice(CatsModule, catsServerOptions());
  await service.listen();
  process.env.CATS_PORT = String(service.port);

  app = await Test.createTestingModule(AppModule).compile();
});

afterAll(async () => {
  await app?.close();
  await service?.close();
  restore('CATS_HOST', previousEnv.host);
  restore('CATS_PORT', previousEnv.port);
});

/** An HTTP app whose client points at a port nothing listens on. */
async function appWithoutService(): Promise<TestingModule> {
  const port = process.env.CATS_PORT;

  process.env.CATS_PORT = '1';

  try {
    return await Test.createTestingModule(AppModule).compile();
  } finally {
    process.env.CATS_PORT = port;
  }
}

/** Events are fire-and-forget: poll until the service has handled one. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(20);
  }

  throw new Error('timed out');
}

describe('request/response over TCP', () => {
  test('creates a cat in the service and reads it back', async () => {
    const created = await request(app)
      .post('/cats')
      .send({ name: '  Tom ', age: 3 })
      .expect(201)
      .json<Cat>();

    expect(created).toEqual({ id: 1, name: 'Tom', age: 3, adoptedBy: null });
    expect(await request(app).get('/cats/1').expect(200).json()).toEqual(created);
    expect(await request(app).get('/cats').expect(200).json()).toEqual([created]);
  });

  test("the service's NotFoundException comes back as a 404", async () => {
    expect(await request(app).get('/cats/999').expect(404).json()).toEqual({
      statusCode: 404,
      message: 'Cat 999 not found',
    });
  });
});

describe('events over TCP', () => {
  test('an adoption event is handled by the service after the HTTP call returns', async () => {
    const cat = await request(app).post('/cats').send({ name: 'Felix', age: 2 }).json<Cat>();

    expect(
      await request(app)
        .post(`/cats/${cat.id}/adoptions`)
        .send({ adopter: 'Ada' })
        .expect(202)
        .json(),
    ).toEqual({ accepted: true });

    const adopted = await eventually(
      () => request(app).get(`/cats/${cat.id}`).json<Cat>(),
      (c) => c.adoptedBy !== null,
    );

    expect(adopted.adoptedBy).toBe('Ada');
  });
});

describe('when the service is down', () => {
  test('a call answers 503', async () => {
    const down = await appWithoutService();

    try {
      expect(await request(down).get('/cats').expect(503).json()).toEqual({
        statusCode: 503,
        message: 'The cats service is unavailable',
      });
    } finally {
      await down.close();
    }
  });

  test('an invalid body is refused with a 400 before the service is called', async () => {
    const down = await appWithoutService();

    try {
      // A 400, not a 503: validation answered before the client tried to reach the service.
      await request(down).post('/cats').send({ name: '', age: -1 }).expect(400);
    } finally {
      await down.close();
    }
  });
});
