# @bunavel/health

Health checks for bunavel: liveness and readiness endpoints, a `HealthCheckService`, and SQL, Redis, S3, queue, outbox, Drizzle, Prisma, Mongoose, TypeORM, microservice, memory, disk and HTTP indicators.

## Install

```sh
bun add bunavel
# only for the queue indicator
bun add bullmq ioredis
```

`bunavel` re-exports it as `bunavel/health`. To install it on its own: `bun add @bunavel/health @bunavel/core @bunavel/http`. Each indicator loads its own bunavel package (for example `@bunavel/sql` or `@bunavel/redis`) when it first runs, so install the ones you check.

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
