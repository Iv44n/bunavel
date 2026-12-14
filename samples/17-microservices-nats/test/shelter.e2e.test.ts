import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import type { MicroserviceApplication } from 'bunavel/microservices';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatsModule } from '../src/cats/cats.module';
import type { Cat } from '../src/cats/interfaces/cat.interface';
import { catsServerOptions } from '../src/config/cats-transport';

const NATS_URL = process.env.TEST_NATS_URL;

if (!NATS_URL) console.warn('Skipping the NATS transport e2e tests: TEST_NATS_URL is not set');

/** Events are fire-and-forget: poll until the service has handled one. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(20);
  }

  throw new Error('timed out');
}

describe.skipIf(!NATS_URL)('the shelter API over NATS', () => {
  let service: MicroserviceApplication | undefined;
  let app: TestingModule;
  const previousUrl = process.env.NATS_URL;

  beforeAll(async () => {
    process.env.NATS_URL = NATS_URL;
    service = await Bunavel.createMicroservice(CatsModule, catsServerOptions());
    await service.listen();
    app = await Test.createTestingModule(AppModule).compile();
  });

  afterAll(async () => {
    await app?.close();
    await service?.close();

    if (previousUrl === undefined) delete process.env.NATS_URL;
    else process.env.NATS_URL = previousUrl;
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

  // Last: it stops the service. NATS answers "no responders" at once, without the timeout.
  test('with no service running, a request answers 503 at once', async () => {
    await service?.close();
    service = undefined;
    expect(await request(app).get('/cats').expect(503).json()).toEqual({
      statusCode: 503,
      message: 'The cats service is unavailable',
    });
  });
});
