# @bunavel/webhooks

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Signed webhooks, outgoing and incoming. Dispatch in your transaction through the outbox with Standard Webhooks signing, retries with backoff, auto-disable, secret rotation and SSRF-safe delivery; verify incoming Standard, Stripe, GitHub or custom signatures on the raw body with exactly-once processing. Stores on Bun.sql (Postgres, MySQL, SQLite) or memory.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/webhooks` (test helpers in `bunavel/webhooks/testing`).

## Example

```ts
import { Injectable, Module, inject } from 'bunavel';
import { OutboxModule } from 'bunavel/outbox';
import { Sql, SqlModule } from 'bunavel/sql';
import { Webhooks, WebhooksModule } from 'bunavel/webhooks';

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    OutboxModule.forRoot(),
    WebhooksModule.forRoot({
      eventTypes: ['order.shipped'],
      store: {}, // Bun.sql, on SqlModule's connection
      encryption: { keys: process.env.WEBHOOK_KEYS!.split(',') },
    }),
  ],
})
export class AppModule {}

@Injectable()
export class OrdersService {
  private readonly sql = inject(Sql);
  private readonly webhooks = inject(Webhooks);

  async ship(order: { id: string; partnerId: string }) {
    await this.sql.begin(async (tx) => {
      await tx`update orders set status = 'shipped' where id = ${order.id}`;
      await this.webhooks.dispatch(tx, {
        type: 'order.shipped',
        tenant: order.partnerId,
        data: order,
      });
    });
  }
}
```

## Documentation

- [/docs/http/webhooks](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/http/webhooks/index.mdx)
- [/docs/http/webhooks/receiving](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/http/webhooks/receiving.mdx)

## License

MIT
