# @bunavel/health

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Health checks for bunavel: liveness and readiness endpoints, a `HealthCheckService`, and SQL, Redis, S3, queue, outbox, schedule, Drizzle, Prisma, Mongoose, TypeORM, microservice, memory, disk and HTTP indicators.

## Install

```sh
bun add bunavel
# only for the queue indicator
bun add bullmq ioredis
```

`bunavel` re-exports it as `bunavel/health`. Each indicator loads the module it checks (for example `bunavel/sql` or `bunavel/redis`) only when it first runs, so an app pays only for what it checks.

## Example

```ts
import { Module } from 'bunavel';
import { HealthModule, redisCheck, sqlCheck } from 'bunavel/health';
import { RedisModule } from 'bunavel/redis';
import { SqlModule } from 'bunavel/sql';

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    RedisModule.forRoot(),
    HealthModule.forRoot({
      checks: [sqlCheck({ name: 'database' }), redisCheck()],
    }),
  ],
})
export class AppModule {}
```

## Documentation

- [/docs/reliability/health-checks](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/reliability/health-checks.mdx)
- [/docs/observability/overview](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/observability/overview.mdx)

## License

MIT
