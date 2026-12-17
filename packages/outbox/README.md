# @bunavel/outbox

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Transactional outbox and inbox on Bun.sql (Postgres, MySQL, SQLite). `Outbox.add(tx)` writes messages in your transaction; a relay claims them with `SKIP LOCKED`, keeps per-key order, retries, dead-letters and wakes on `LISTEN/NOTIFY`, and publishes to BullMQ, Inngest, in-process events, a microservice or a function.

## Install

```sh
bun add bunavel
# only for the BullMQ publisher
bun add bullmq ioredis
# only for the Inngest publisher
bun add inngest
```

`bunavel` re-exports it as `bunavel/outbox`; publishers use the packages they target (`bunavel/queue` with `bullmq` and `ioredis`, `bunavel/inngest`, `bunavel/events`, `bunavel/microservices`).

## Example

```ts
import { Module, inject } from 'bunavel';
import { QueueModule } from 'bunavel/queue';
import { Outbox, OutboxModule, queuePublisher } from 'bunavel/outbox';
import { Sql, SqlModule } from 'bunavel/sql';

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    QueueModule.forRoot({ connection: process.env.REDIS_URL }),
    QueueModule.registerQueue({ name: 'emails' }),
    OutboxModule.forRoot({
      publishers: { emails: queuePublisher({ queue: 'emails' }) },
    }),
  ],
})
export class AppModule {}

export class OrdersService {
  private readonly sql = inject(Sql);
  private readonly outbox = inject(Outbox);

  place(order: { id: string }) {
    return this.sql.begin(async (tx) => {
      await tx`insert into orders ${tx(order)}`;
      await this.outbox.add(tx, [{ topic: 'email.receipt', key: order.id, payload: order }]);
    });
  }
}
```

## Documentation

- [/docs/reliability/transactional-outbox](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/reliability/transactional-outbox.mdx)

## License

MIT
