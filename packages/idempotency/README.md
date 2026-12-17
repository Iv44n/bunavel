# @bunavel/idempotency

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Idempotency keys for bunavel HTTP routes, following the IETF `Idempotency-Key` header: the first request runs and its response is stored, repeats are replayed with `Idempotent-Replayed`, a reused key with another payload answers 422, and a concurrent duplicate answers 409 (or waits). Memory, Redis (`Bun.redis`) and SQL (`Bun.sql`) stores.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/idempotency`.

## Example

```ts
import { Module } from 'bunavel';
import { IdempotencyModule, redisStore } from 'bunavel/idempotency';
import { hours } from 'bunavel/throttler';
import { PaymentsModule } from './payments/payments.module';

@Module({
  imports: [IdempotencyModule.forRoot({ store: redisStore(), ttl: hours(24) }), PaymentsModule],
})
export class AppModule {}
```

Then mark a route with `@Idempotent()` (from `bunavel/idempotency`).

## Documentation

- [/docs/reliability/idempotency-keys](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/reliability/idempotency-keys.mdx)

## License

MIT
