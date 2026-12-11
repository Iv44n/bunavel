import { SQL } from 'bun';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { OutboxModule, OutboxRelay } from 'bunavel/outbox';
import {
  WebhookWorker,
  WebhooksModule,
  type WebhookEvent,
  type WebhooksModuleOptions,
} from 'bunavel/webhooks';
import { FakeWebhookReceiver } from 'bunavel/webhooks/testing';

export const quiet = { debug() {}, info() {}, warn() {}, error() {} };

export interface Booted {
  app: Application;
  sql: SQL;
  fake: FakeWebhookReceiver;
  events: WebhookEvent[];
  /** Fan out committed messages, then run one worker round. */
  deliver(): Promise<{ claimed: number; delivered: number; retried: number; failed: number }>;
  close(): Promise<void>;
}

/** An app with the outbox on SQLite (in memory) and webhooks over a fake receiver. */
export async function bootWebhooks(
  options: WebhooksModuleOptions = {},
  extra: { controllers?: Class[]; providers?: Class[]; sql?: SQL } = {},
): Promise<Booted> {
  const sql = extra.sql ?? new SQL(':memory:');
  const fake = new FakeWebhookReceiver();
  const events: WebhookEvent[] = [];

  @Module({
    imports: [
      OutboxModule.forRoot({ sql, logger: quiet, relay: { enabled: false } }),
      WebhooksModule.forRoot({
        eventTypes: ['order.shipped', 'order.cancelled'],
        transport: fake,
        worker: { enabled: false },
        logger: quiet,
        onEvent: (e) => events.push(e),
        ...options,
      }),
    ],
    controllers: extra.controllers ?? [],
    providers: extra.providers ?? [],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  await app.init();

  return {
    app,
    sql,
    fake,
    events,
    async deliver() {
      await app.get(OutboxRelay).runOnce();

      return app.get(WebhookWorker).runOnce();
    },
    async close() {
      await app.close();

      if (!extra.sql) await sql.close();
    },
  };
}
