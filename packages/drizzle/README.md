# @bunavel/drizzle

Drizzle ORM for bunavel on Bun's own drivers (`Bun.sql` for Postgres, `bun:sqlite`; MySQL and SQLite through `Bun.sql` need drizzle-orm 1.0). Provides `DrizzleModule`, named databases, a shared `SqlModule` pool, `@Transactional()` on AsyncLocalStorage, and outbox writes inside a Drizzle transaction.

## Install

```sh
bun add bunavel drizzle-orm
```

`bunavel` re-exports it as `bunavel/drizzle`, and the Postgres `jsonb()` / `json()` columns for Bun.sql as `bunavel/drizzle/pg` (`@bunavel/drizzle/pg`). To install it on its own: `bun add @bunavel/drizzle @bunavel/core @bunavel/sql drizzle-orm`.

## Example

```ts
import { Module } from 'bunavel';
import { DrizzleModule } from 'bunavel/drizzle';
import { SqlModule } from 'bunavel/sql';
import { dbSchema } from './db/db';

@Module({
  imports: [
    SqlModule.forRoot(process.env.DATABASE_URL!),
    DrizzleModule.forRoot({ sql: 'default', schema: dbSchema }),
  ],
})
export class AppModule {}
```

## Documentation

- [/docs/data/drizzle](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/drizzle.mdx)
- [/docs/data/overview](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/overview.mdx)

## License

MIT
