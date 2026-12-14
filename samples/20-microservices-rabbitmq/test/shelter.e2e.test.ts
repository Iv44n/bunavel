import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { connect, type Channel } from 'amqplib';
import { Bunavel } from 'bunavel';
import type { MicroserviceApplication } from 'bunavel/microservices';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatsModule } from '../src/cats/cats.module';
import type { Cat } from '../src/cats/interfaces/cat.interface';
import { CATS_QUEUE, catsServerOptions } from '../src/config/cats-transport';

const RMQ_URL = process.env.TEST_RMQ_URL;

if (!RMQ_URL) console.warn('Skipping the RabbitMQ transport e2e tests: TEST_RMQ_URL is not set');

/** Events are fire-and-forget: poll until the service has handled one. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(20);
  }

  throw new Error('timed out');
}

/** Runs `fn` on a channel of a connection of its own. */
async function withChannel<T>(fn: (channel: Channel) => Promise<T>): Promise<T> {
  const connection = await connect(RMQ_URL!);

  try {
    return await fn(await connection.createChannel());
  } finally {
    await connection.close();
  }
}

/** Deletes the sample's queue, so every run starts from an empty one. */
const deleteQueue = () => withChannel((channel) => channel.deleteQueue(CATS_QUEUE));

describe.skipIf(!RMQ_URL)('the shelter API over RabbitMQ', () => {
  let service: MicroserviceApplication | undefined;
  let app: TestingModule | undefined;
  const previousUrl = process.env.RMQ_URL;

  beforeAll(async () => {
    process.env.RMQ_URL = RMQ_URL;
    await deleteQueue();
    service = await Bunavel.createMicroservice(CatsModule, catsServerOptions());
    await service.listen();
    app = await Test.createTestingModule(AppModule).compile();
  });

  afterAll(async () => {
    await app?.close();
    await service?.close();

    if (RMQ_URL) await deleteQueue();

    if (previousUrl === undefined) delete process.env.RMQ_URL;
    else process.env.RMQ_URL = previousUrl;
  });

  test('creates a cat in the service and reads it back', async () => {
    const created = await request(app!)
      .post('/cats')
      .send({ name: '  Tom ', age: 3 })
      .expect(201)
      .json<Cat>();

    expect(created).toEqual({ id: 1, name: 'Tom', age: 3, adoptedBy: null });
    expect(await request(app!).get('/cats/1').expect(200).json()).toEqual(created);
    expect(await request(app!).get('/cats').expect(200).json()).toEqual([created]);
  });

  test("the service's NotFoundException comes back as a 404", async () => {
    expect(await request(app!).get('/cats/999').expect(404).json()).toEqual({
      statusCode: 404,
      message: 'Cat 999 not found',
    });
  });

  test('an adoption event is handled by the service after the HTTP call returns', async () => {
    const cat = await request(app!).post('/cats').send({ name: 'Felix', age: 2 }).json<Cat>();

    await request(app!).post(`/cats/${cat.id}/adoptions`).send({ adopter: 'Ada' }).expect(202);

    const adopted = await eventually(
      () => request(app!).get(`/cats/${cat.id}`).json<Cat>(),
      (c) => c.adoptedBy !== null,
    );

    expect(adopted.adoptedBy).toBe('Ada');
  });

  test('every message was acknowledged: none is back in the queue once the service is gone', async () => {
    // Closing the service closes its channel: an unacknowledged message would return to the queue.
    await app?.close();
    await service?.close();
    app = undefined;
    service = undefined;

    const { messageCount } = await withChannel((channel) => channel.checkQueue(CATS_QUEUE));

    expect(messageCount).toBe(0);
  });
});
