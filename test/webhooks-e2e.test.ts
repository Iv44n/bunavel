import { afterEach, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Controller, Module, Post, type Application, type Ctx } from 'bunavel';
import { Outbox, OutboxModule } from 'bunavel/outbox';
import {
  VerifyWebhook,
  WebhookEndpoints,
  Webhooks,
  WebhooksModule,
  HttpWebhookTransport,
  generateSecret,
  incomingWebhook,
  type WebhookEvent,
} from 'bunavel/webhooks';
import { quiet } from './fixtures/webhooks-app';

/*
 * Two apps over real HTTP: a sender (outbox relay and webhook worker running, the default
 * HTTP transport with its SSRF checks, allowed to reach loopback) and a receiver served by
 * Bun.serve with @VerifyWebhook.
 */
const apps: Application[] = [];
const clients: SQL[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();

  while (clients.length) await clients.pop()!.close();
});

const received: Array<{ id: string; type: string; data: unknown }> = [];

@Controller('/webhooks')
class PartnerController {
  @Post('/orders')
  @VerifyWebhook('shop')
  receive(ctx: Ctx) {
    const w = incomingWebhook<{ type: string; data: unknown }>(ctx);

    received.push({ id: w.id, type: w.payload.type, data: w.payload.data });

    return null;
  }
}

async function receiver(secrets: string[]): Promise<{ app: Application; url: string }> {
  const sql = new SQL(':memory:');

  clients.push(sql);
  @Module({
    imports: [
      OutboxModule.forRoot({ sql, logger: quiet, relay: { enabled: false } }),
      WebhooksModule.forRoot({
        outgoing: false,
        logger: quiet,
        receivers: { shop: { scheme: 'standard', secret: secrets } },
      }),
    ],
    controllers: [PartnerController],
  })
  class ReceiverModule {}
  const app = await Bunavel.create(ReceiverModule);

  apps.push(app);
  const server = await app.listen({ port: 0, hostname: '127.0.0.1' });

  return { app, url: `http://127.0.0.1:${server.port}/webhooks/orders` };
}

async function sender(events: WebhookEvent[]): Promise<Application> {
  const sql = new SQL(':memory:');

  clients.push(sql);
  @Module({
    imports: [
      OutboxModule.forRoot({ sql, logger: quiet, relay: { pollInterval: '50ms' } }),
      WebhooksModule.forRoot({
        eventTypes: ['order.shipped'],
        logger: quiet,
        onEvent: (e) => events.push(e),
        delivery: { allowHttp: true, allowPrivateNetworks: true, timeout: '5s' },
        worker: { pollInterval: '50ms' },
        secretRotationOverlap: '1h',
      }),
    ],
  })
  class SenderModule {}
  const app = await Bunavel.create(SenderModule);

  apps.push(app);
  await app.init();

  return app;
}

async function until(fn: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(10);
  }
}

test('a dispatched webhook reaches a real receiver, verified, once; a rotation keeps it verifying', async () => {
  received.length = 0;
  const secret = generateSecret();
  const events: WebhookEvent[] = [];
  const shop = await sender(events);
  const scope = { tenant: 'partner-1' };
  const endpoints = shop.get(WebhookEndpoints);
  const outbox = shop.get(Outbox);
  const webhooks = shop.get(Webhooks);
  const partner = await receiver([secret]);
  const { endpoint } = await endpoints.create(scope, {
    url: partner.url,
    eventTypes: ['order.shipped'],
    secret,
  });

  const { id } = await outbox.transaction((tx) =>
    webhooks.dispatch(tx, { type: 'order.shipped', tenant: 'partner-1', data: { orderId: 'o1' } }),
  );

  webhooks.notify();
  await until(() => received.length === 1);
  expect(received[0]).toEqual({ id, type: 'order.shipped', data: { orderId: 'o1' } });
  await until(() => events.some((e) => e.type === 'delivered'));
  expect(events.find((e) => e.type === 'delivered')).toMatchObject({ statusCode: 204 });

  // Rotate: the receiver still trusts only the old secret, and verifies (both signatures are sent).
  const { secret: next } = await endpoints.rotateSecret(scope, endpoint.id);

  await outbox.transaction((tx) =>
    webhooks.dispatch(tx, { type: 'order.shipped', tenant: 'partner-1', data: { orderId: 'o2' } }),
  );
  webhooks.notify();
  await until(() => received.length === 2);

  // A receiver that switched to the new secret verifies too.
  const switched = await receiver([next]);

  await endpoints.update(scope, endpoint.id, { url: switched.url });
  await outbox.transaction((tx) =>
    webhooks.dispatch(tx, { type: 'order.shipped', tenant: 'partner-1', data: { orderId: 'o3' } }),
  );
  webhooks.notify();
  await until(() => received.length === 3);
  expect(received.map((r) => (r.data as { orderId: string }).orderId)).toEqual(['o1', 'o2', 'o3']);
  expect(events.filter((e) => e.type !== 'delivered')).toEqual([]);
}, 20_000);

test('an endpoint resolving to a blocked address is never contacted', async () => {
  const events: WebhookEvent[] = [];
  const sql = new SQL(':memory:');

  clients.push(sql);
  @Module({
    imports: [
      OutboxModule.forRoot({ sql, logger: quiet, relay: { pollInterval: '50ms' } }),
      WebhooksModule.forRoot({
        logger: quiet,
        onEvent: (e) => events.push(e),
        worker: { pollInterval: '50ms' },
        // The production transport, with a resolver that answers loopback for the partner's name.
        transport: new HttpWebhookTransport({
          allowHttp: false,
          allowPrivateNetworks: false,
          allowedAddresses: [],
          lookup: async () => [{ address: '127.0.0.1' }],
        }),
      }),
    ],
  })
  class StrictModule {}
  const app = await Bunavel.create(StrictModule);

  apps.push(app);
  await app.init();
  // The name passes when saved; at send time it resolves to loopback and is blocked.
  await app
    .get(WebhookEndpoints)
    .create({ tenant: 't' }, { url: 'https://hooks.partner.test/hook', eventTypes: ['*'] });
  await app
    .get(Outbox)
    .transaction((tx) => app.get(Webhooks).dispatch(tx, { type: 'x', tenant: 't', data: {} }));
  app.get(Webhooks).notify();
  await until(() => events.some((e) => e.type === 'delivery-failed'), 10_000);
  const blocked = events.find((e) => e.type === 'destination-blocked');

  expect(blocked).toMatchObject({ address: '127.0.0.1' });
  expect(events.find((e) => e.type === 'delivery-failed')).toMatchObject({
    reason: 'destination-blocked',
  });
}, 20_000);
