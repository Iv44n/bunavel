# @bunavel/locks

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Distributed locks for bunavel: leases with fencing tokens, `@OnOneInstance`, `@WithoutOverlapping` and `@LeaderElection`, with Postgres (`Bun.sql`), Redis (`Bun.redis`) and in-memory stores.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/locks` and `bunavel/locks/testing`.

## Example

```ts
import { Module } from 'bunavel';
import { LocksModule, OnOneInstance, postgresLockStore } from 'bunavel/locks';
import { Cron, ScheduleModule } from 'bunavel/schedule';
import { SqlModule } from 'bunavel/sql';

export class Invoices {
  @Cron('0 2 * * *')
  @OnOneInstance() // one instance runs each tick; the others skip it
  async exportNightly() {
    // ...
  }
}

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    ScheduleModule.forRoot(),
    LocksModule.forRoot({ store: postgresLockStore() }), // or redisLockStore()
  ],
  providers: [Invoices],
})
export class AppModule {}
```

## Documentation

- [/docs/reliability/distributed-locks](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/reliability/distributed-locks.mdx)

## License

MIT
