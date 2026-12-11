import { afterEach, expect, test } from 'bun:test';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { SQL } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import { EventEmitter, EventsModule } from 'bunavel/events';
import { Outbox, OutboxModule, OutboxRelay } from 'bunavel/outbox';
import {
  WebhookEndpoints,
  WebhookWorker,
  Webhooks,
  WebhooksConfigError,
  WebhooksEvents,
  WebhooksModule,
  type WebhookEvent,
} from 'bunavel/webhooks';
import { FakeWebhookReceiver } from 'bunavel/webhooks/testing';
import { quiet } from './fixtures/webhooks-app';

const apps: Application[] = [];
const clients: SQL[] = [];

afterEach(async () => {
  while (apps.length)
    await apps
      .pop()!
      .close()
      .catch(() => {});

  while (clients.length) await clients.pop()!.close();
});

const memory = () => {
  const sql = new SQL(':memory:');

  clients.push(sql);

  return sql;
};

test('forRootAsync, with events on @bunavel/events, listeners and diagnostics_channel', async () => {
  const fake = new FakeWebhookReceiver();
  const sql = memory();

  @Module({
    imports: [
      EventsModule.forRoot(),
      OutboxModule.forRoot({ sql, logger: quiet, relay: { enabled: false } }),
      WebhooksModule.forRootAsync({
        useFactory: async () => ({
          eventTypes: ['a'],
          transport: fake,
          worker: { enabled: false },
          logger: quiet,
        }),
      }),
    ],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  const fromEmitter: unknown[] = [];

  app.get(EventEmitter).on('webhooks.delivered', (e: unknown) => void fromEmitter.push(e));
  const fromListener: WebhookEvent[] = [];

  app.get(WebhooksEvents).on((e) => fromListener.push(e));
  const fromChannel: unknown[] = [];
  const onChannel = (m: unknown) => void fromChannel.push(m);

  subscribe('bunavel:webhooks:delivered', onChannel);

  try {
    await app
      .get(WebhookEndpoints)
      .create({ tenant: 't' }, { url: 'https://h.example.com/', eventTypes: ['a'] });
    const outbox = app.get(Outbox);

    await outbox.transaction((tx) =>
      app.get(Webhooks).dispatch(tx, { type: 'a', tenant: 't', data: 1 }),
    );
    await app.get(OutboxRelay).runOnce();
    await app.get(WebhookWorker).runOnce();
  } finally {
    unsubscribe('bunavel:webhooks:delivered', onChannel);
  }

  expect(fake.sent).toHaveLength(1);
  expect(fromListener.map((e) => e.type)).toEqual(['delivered']);
  expect(fromEmitter).toHaveLength(1);
  expect(fromChannel).toHaveLength(1);
});

test('forRootAsync: outbox.topic and outgoing must be given beside the factory', async () => {
  const sql = memory();

  @Module({
    imports: [
      OutboxModule.forRoot({ sql, logger: quiet, relay: { enabled: false } }),
      WebhooksModule.forRootAsync({
        useFactory: () => ({ outbox: { topic: 'other' }, logger: quiet }),
      }),
    ],
  })
  class AppModule {}
  await expect(Bunavel.create(AppModule)).rejects.toBeInstanceOf(WebhooksConfigError);
});

test('outgoing webhooks without OutboxModule fail at boot', async () => {
  @Module({ imports: [WebhooksModule.forRoot({ logger: quiet })] })
  class AppModule {}
  await expect(Bunavel.create(AppModule)).rejects.toThrow(/OutboxModule/);
});

test('a receive-only service needs no outbox when it does not deduplicate', async () => {
  @Module({
    imports: [
      WebhooksModule.forRoot({
        outgoing: false,
        logger: quiet,
        receivers: { p: { scheme: 'github', secret: 's', dedupe: false } },
      }),
    ],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  @Module({
    imports: [
      WebhooksModule.forRoot({
        outgoing: false,
        logger: quiet,
        receivers: { p: { scheme: 'github', secret: 's' } },
      }),
    ],
  })
  class DedupeModule {}
  await expect(Bunavel.create(DedupeModule)).rejects.toThrow(/inbox/);
});

test('the worker loop starts at bootstrap and stops on close', async () => {
  const fake = new FakeWebhookReceiver();
  const sql = memory();

  @Module({
    imports: [
      OutboxModule.forRoot({ sql, logger: quiet, relay: { pollInterval: '20ms' } }),
      WebhooksModule.forRoot({ transport: fake, logger: quiet, worker: { pollInterval: '20ms' } }),
    ],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  await app.init();
  const worker = app.get(WebhookWorker);

  expect(worker.running).toBe(true);
  await app
    .get(WebhookEndpoints)
    .create({ tenant: 't' }, { url: 'https://h.example.com/', eventTypes: ['*'] });
  await app
    .get(Outbox)
    .transaction((tx) => app.get(Webhooks).dispatch(tx, { type: 'x', tenant: 't', data: {} }));
  const end = Date.now() + 3000;

  while (fake.sent.length === 0 && Date.now() < end) await Bun.sleep(10);

  expect(fake.sent).toHaveLength(1);
  await app.close();
  expect(worker.running).toBe(false);
});
