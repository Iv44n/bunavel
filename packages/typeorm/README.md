# @bunavel/typeorm

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`TypeOrmModule` for bunavel: `forRoot`, `forRootAsync` and `forFeature`, several data sources, `autoLoadEntities`, `@InjectRepository`, `@InjectDataSource` and `@InjectEntityManager`, `@Transactional()` that injected repositories follow, TypeORM's entity decorators on standard decorators, and a `bun:sqlite` driver.

## Install

```sh
bun add bunavel typeorm
```

`bunavel` re-exports it as `bunavel/typeorm`. Add your database driver (for example `pg`) as TypeORM requires.

## Example

```ts
import { Module } from 'bunavel';
import { Column, Entity, PrimaryGeneratedColumn, TypeOrmModule } from 'bunavel/typeorm';

@Entity('cats')
export class Cat {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') name!: string;
  @Column('int') age!: number;
}

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: process.env.DATABASE_URL,
      autoLoadEntities: true,
    }),
    TypeOrmModule.forFeature([Cat]),
  ],
})
export class AppModule {}
```

## Documentation

- [/docs/data/typeorm](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/typeorm.mdx)

## License

MIT
