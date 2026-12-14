import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Admin } from '@platformatic/kafka';
import { Bunavel } from 'bunavel';
import type { MicroserviceApplication } from 'bunavel/microservices';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatsModule } from '../src/cats/cats.module';
import { CatsPatterns } from '../src/cats/cats.patterns';
import type { Cat } from '../src/cats/interfaces/cat.interface';
import {
  CONSUMER_GROUPS,
  DEAD_LETTER_TOPIC,
  catsServerOptions,
} from '../src/config/cats-transport';

const KAFKA_BROKERS = process.env.TEST_KAFKA_BROKERS;

if (!KAFKA_BROKERS)
  console.warn('Skipping the Kafka transport e2e tests: TEST_KAFKA_BROKERS is not set');

// Joining consumer groups takes a few seconds.
setDefaultTimeout(60_000);

/** Events are fire-and-forget: poll until the service has handled one. */
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const value = await read();

    if (done(value)) return value;

    await Bun.sleep(50);
  }

  throw new Error('timed out');
}

/**
 * Deletes the sample's topics (the dead-letter topic too) and consumer groups, so every run
 * starts from empty ones. Groups can only be deleted once their members left.
 */
async function dropKafkaState(): Promise<void> {
  const admin = new Admin({
    clientId: 'sample-19-admin',
    bootstrapBrokers: KAFKA_BROKERS!.split(','),
  });
  const topics = [
    ...Object.values(CatsPatterns).flatMap((t) => [t, `${t}.reply`]),
    DEAD_LETTER_TOPIC,
  ];

  try {
    const existingTopics = new Set(await admin.listTopics());
    const ourTopics = topics.filter((t) => existingTopics.has(t));

    if (ourTopics.length) await admin.deleteTopics({ topics: ourTopics });

    const existingGroups = await admin.listGroups();
    const ourGroups = CONSUMER_GROUPS.filter((g) => existingGroups.has(g));

    if (ourGroups.length) await admin.deleteGroups({ groups: ourGroups });
  } finally {
    await admin.close();
  }
}

describe.skipIf(!KAFKA_BROKERS)('the shelter API over Kafka', () => {
  let service: MicroserviceApplication;
  let app: TestingModule;

  const previousBrokers = process.env.KAFKA_BROKERS;

  beforeAll(async () => {
    process.env.KAFKA_BROKERS = KAFKA_BROKERS;
    await dropKafkaState();
    service = await Bunavel.createMicroservice(CatsModule, catsServerOptions());
    await service.listen();
    app = await Test.createTestingModule(AppModule).compile(); // connects the client at boot
  });

  afterAll(async () => {
    await app?.close();
    await service?.close();

    if (KAFKA_BROKERS) await dropKafkaState();

    if (previousBrokers === undefined) delete process.env.KAFKA_BROKERS;
    else process.env.KAFKA_BROKERS = previousBrokers;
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
});
