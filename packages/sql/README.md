# @bunavel/sql

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`SqlModule` on Bun's native SQL client: Postgres, MySQL and SQLite behind one injectable `Sql`.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/sql`.

## Example

```ts
import { Module, inject } from 'bunavel';
import { Sql, SqlModule } from 'bunavel/sql';

export interface Cat {
  id: number;
  name: string;
  age: number;
}

export class CatsRepository {
  private readonly sql = inject(Sql);

  async findOne(id: number): Promise<Cat | undefined> {
    const [cat] = await this.sql<Cat[]>`select id, name, age from cats where id = ${id}`;

    return cat;
  }
}

@Module({
  imports: [SqlModule.forRoot(process.env.DATABASE_URL!)],
  providers: [CatsRepository],
})
export class AppModule {}
```

## Documentation

- [/docs/data/sql](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/sql.mdx)

## License

MIT
