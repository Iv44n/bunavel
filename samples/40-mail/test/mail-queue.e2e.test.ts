import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { testTransport } from 'bunavel/mail';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

/*
 * Against a real Redis (TEST_REDIS_URL): receipts go through the BullMQ `mail` queue and the
 * built-in processor sends them. Queue keys are prefixed with sample_40_mail and deleted at the end.
 */
const REDIS_URL = process.env.TEST_REDIS_URL;
const PREFIX = 'sample_40_mail';

/** Removes this test's queue keys, before (leftovers of a crashed run) and after. */
async function deleteKeys() {
  const redis = new RedisClient(REDIS_URL!);
  const keys = (await redis.send('KEYS', [`${PREFIX}:*`])) as string[];

  if (keys.length > 0) await redis.send('DEL', keys);

  redis.close();
}

async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(10);
  }
}

describe.skipIf(!REDIS_URL)('mail queue (TEST_REDIS_URL)', () => {
  const outbox = testTransport();
  let app: TestingModule;

  beforeAll(async () => {
    await deleteKeys();
    app = await Test.createTestingModule({
      imports: [AppModule.forRoot({ transport: outbox, redisUrl: REDIS_URL, queuePrefix: PREFIX })],
    }).compile();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await deleteKeys();
  });

  test('a receipt is queued during the request and sent by the worker', async () => {
    const { order, receipt } = await request(app)
      .post('/orders')
      .send({ email: 'ada@example.com', item: 'Scratching post', total: 25 })
      .expect(201)
      .json<{ order: { id: string }; receipt: { queued: boolean; jobId?: string } }>();

    expect(receipt.queued).toBe(true);
    expect(receipt.jobId).toBeString();

    await until(() => outbox.sent.length === 1);
    const mail = outbox.last!;

    expect(mail.to).toEqual([{ name: undefined, address: 'ada@example.com' }]);
    expect(mail.idempotencyKey).toBe(`order-${order.id}-receipt`);
    expect(new TextDecoder().decode(mail.attachments[0]?.content)).toContain('Scratching post');
  });
});
