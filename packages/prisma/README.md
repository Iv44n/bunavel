# @bunavel/prisma

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`PrismaModule` for Prisma 7: your generated `PrismaClient` is connected at boot and disconnected on shutdown, with named clients and `@Transactional()` over interactive transactions with AsyncLocalStorage. `PrismaBunSql` is a driver adapter on Bun.sql that can share a `bunavel/sql` pool.

## Install

```sh
bun add bunavel @prisma/client
```

`bunavel` re-exports it as `bunavel/prisma`; you pass the `PrismaClient` generated in your own project.

## Example

```ts
import { Module } from 'bunavel';
import { PrismaModule } from 'bunavel/prisma';
import { SqlModule } from 'bunavel/sql';
import { PrismaClient } from './generated/prisma/client';

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    PrismaModule.forRoot({ client: PrismaClient, sql: 'default' }),
  ],
})
export class AppModule {}
```

## Documentation

- [/docs/data/prisma](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/prisma.mdx)

## License

MIT
