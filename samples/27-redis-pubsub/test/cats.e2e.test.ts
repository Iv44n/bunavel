import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RedisPubSub } from 'bunavel/redis';
import { Test, request, type TestingModule } from 'bunavel/testing';
import type { ActivityEntry } from '../src/activity/activity.service';
import { AppModule } from '../src/app.module';
import { CAT_CREATED, CAT_DELETED, type CatCreatedEvent } from '../src/cats/cats.events';

/*
 * Against a real Redis (TEST_REDIS_URL). Channels are prefixed with sample-27: and pub/sub
 * stores nothing, so there is nothing to clean up. Another run at once hears the same channels,
 * so the checks look for their own events rather than exact lists.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
const savedRedisUrl = process.env.REDIS_URL;

type Cat = { id: number; name: string; age: number };

/** Pub/sub delivery is asynchronous: poll until `check` passes or a second has gone by. */
async function eventually(check: () => Promise<void>) {
  const deadline = Date.now() + 1000;

  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;

      await Bun.sleep(10);
    }
  }
}

const activity = (app: TestingModule) =>
  request(app).get('/activity').expect(200).json<ActivityEntry[]>();

describe.skipIf(!REDIS_URL)('cats API with Redis pub/sub (TEST_REDIS_URL)', () => {
  let app: TestingModule;

  beforeAll(async () => {
    process.env.REDIS_URL = REDIS_URL;
    app = await Test.createTestingModule(AppModule).compile();
    // init() subscribes the @OnRedisMessage() listeners.
    await app.init();
    await app.get(RedisPubSub).ready();
  });

  afterAll(async () => {
    await app?.close();

    if (savedRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = savedRedisUrl;
  });

  test('creating a cat publishes it, and the listener records it', async () => {
    const pubsub = app.get(RedisPubSub);
    const heard: CatCreatedEvent[] = [];
    const off = await pubsub.subscribeJson<CatCreatedEvent>(CAT_CREATED, (cat) => heard.push(cat));
    const tom = await request(app)
      .post('/cats')
      .send({ name: 'Tom', age: 3 })
      .expect(201)
      .json<Cat>();

    await eventually(async () => {
      expect(heard).toContainEqual(tom);
      expect(await activity(app)).toContainEqual({
        message: `Tom (#${tom.id}) arrived`,
        channel: CAT_CREATED,
      });
    });
    await off();
  });

  test('deleting a cat publishes the deletion', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Felix', age: 2 })
      .expect(201)
      .json<Cat>();

    await request(app).delete(`/cats/${cat.id}`).expect(204);
    await request(app).get(`/cats/${cat.id}`).expect(404);
    await eventually(async () => {
      expect(await activity(app)).toContainEqual({
        message: `cat #${cat.id} left`,
        channel: CAT_DELETED,
      });
    });
  });

  test('the listener hears events published by another instance', async () => {
    // Stands in for another instance of the app publishing on the same Redis.
    await app.get(RedisPubSub).publishJson(CAT_CREATED, { id: 99, name: 'Garfield', age: 5 });
    await eventually(async () => {
      expect(await activity(app)).toContainEqual({
        message: 'Garfield (#99) arrived',
        channel: CAT_CREATED,
      });
    });
  });
});
