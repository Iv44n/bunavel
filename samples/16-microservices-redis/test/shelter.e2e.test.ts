import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import type { MicroserviceApplication } from 'bunavel/microservices';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatsModule } from '../src/cats/cats.module';
import type { Cat } from '../src/cats/interfaces/cat.interface';
import { catsServerOptions } from '../src/config/cats-transport';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (!REDIS_URL) console.warn('Skipping the Redis transport e2e tests: TEST_REDIS_URL is not set');

/** Events are fire-and-forget: poll until the service has handled one. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(20);
  }

  throw new Error('timed out');
}

describe.skipIf(!REDIS_URL)('the shelter API over Redis', () => {
  let service: MicroserviceApplication | undefined;
  let app: TestingModule;
  const previousUrl = process.env.REDIS_URL;

  beforeAll(async () => {
    process.env.REDIS_URL = REDIS_URL;
    service = await Bunavel.createMicroservice(CatsModule, catsServerOptions());
    await service.listen();
    app = await Test.createTestingModule(AppModule).compile();
  });

  afterAll(async () => {
    await app?.close();
    await service?.close();

    if (previousUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = previousUrl;
  });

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

  test('an adoption event is handled by the service after the HTTP call returns', async () => {
    const cat = await request(app).post('/cats').send({ name: 'Felix', age: 2 }).json<Cat>();

    await request(app).post(`/cats/${cat.id}/adoptions`).send({ adopter: 'Ada' }).expect(202);

    const adopted = await eventually(
      () => request(app).get(`/cats/${cat.id}`).json<Cat>(),
      (c) => c.adoptedBy !== null,
    );

    expect(adopted.adoptedBy).toBe('Ada');
  });

  // Last: it stops the service. Nobody is subscribed then, so the request waits out the
  // client's 5 s timeout.
  test('with no service subscribed, a request answers 504 at the timeout', async () => {
    await service?.close();
    service = undefined;
    expect(await request(app).get('/cats').expect(504).json()).toEqual({
      statusCode: 504,
      message: 'The cats service did not answer in time',
    });
  }, 10_000);
});
