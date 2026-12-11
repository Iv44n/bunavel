import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  BunSqliteDriver,
  Column,
  Entity,
  InjectRepository,
  PrimaryColumn,
  TypeOrmModule,
  getDataSourceToken,
  type TypeOrmModuleOptions,
} from 'bunavel/typeorm';
import { DataSource, type Repository } from 'typeorm';
import { Post, TagSchema, User } from './fixtures/typeorm/entities';
import { typeormSuite } from './fixtures/typeorm/suite';

// TypeORM's better-sqlite3 driver on bun:sqlite (BunSqliteDriver), with no database server.
const dir = mkdtempSync(join(tmpdir(), 'bunavel-typeorm-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;

const sqlite = (): TypeOrmModuleOptions => ({
  type: 'better-sqlite3',
  database: join(dir, `db-${++files}.sqlite`),
  synchronize: true,
});

typeormSuite(
  'TypeOrmModule on bun:sqlite',
  sqlite,
  async (ds) => {
    for (const t of ['to_posts', 'to_tags', 'to_users']) await ds.query(`delete from ${t}`);
  },
  { singleConnection: true },
);

@Entity('to_files')
class StoredFile {
  @PrimaryColumn('varchar') name!: string;
  @Column('blob') body!: Buffer;
  @Column('bigint') size!: string;
}

class Files {
  @InjectRepository(StoredFile, 'files') readonly files!: Repository<StoredFile>;
  @InjectRepository(User) readonly users!: Repository<User>;
}

const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []) {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

describe('TypeOrmModule: bun:sqlite specifics and registration', () => {
  test('type better-sqlite3 runs on BunSqliteDriver: blobs are Buffers, the file persists', async () => {
    const database = join(dir, 'files.sqlite');
    const app = await boot(
      [
        TypeOrmModule.forRoot({ ...sqlite(), entities: [User, Post, TagSchema] }),
        TypeOrmModule.forRoot({
          name: 'files',
          type: 'better-sqlite3',
          database,
          synchronize: true,
          autoLoadEntities: true,
        }),
        TypeOrmModule.forFeature([StoredFile], 'files'),
        TypeOrmModule.forFeature([User]),
      ],
      [Files],
    );
    const ds = app.get(getDataSourceToken('files'));

    expect(ds.driver.options).toMatchObject({ driver: BunSqliteDriver });
    const { files: stored, users } = app.get(Files);

    await stored.save({ name: 'a.bin', body: Buffer.from([0, 1, 255]), size: '9007199254740993' });
    const read = await stored.findOneByOrFail({ name: 'a.bin' });

    expect(Buffer.isBuffer(read.body)).toBe(true);
    expect([...read.body]).toEqual([0, 1, 255]);
    expect(ds.entityMetadatas.map((m) => m.tableName)).toEqual(['to_files']);
    await users.save({ name: 'two data sources' });
    await app.close();
    apps.length = 0;

    const reopened = new DataSource({
      type: 'better-sqlite3',
      database,
      driver: BunSqliteDriver,
      entities: [StoredFile],
    });

    await reopened.initialize();
    expect(await reopened.getRepository(StoredFile).count()).toBe(1);
    await reopened.destroy();
  });

  test('forRoot refuses bad options; a failing initialize fails boot naming the data source', async () => {
    expect(() => TypeOrmModule.forRoot({} as never)).toThrow(/type is required/);
    expect(() => TypeOrmModule.forRoot({ ...sqlite(), retryAttempts: -1 })).toThrow(
      /retryAttempts/,
    );
    expect(() => TypeOrmModule.forRootAsync({})).toThrow(/exactly one of useFactory/);
    await expect(
      boot([
        TypeOrmModule.forRoot({
          name: 'broken',
          type: 'better-sqlite3',
          database: join(dir, 'missing', 'nope.sqlite'),
          fileMustExist: true,
          retryAttempts: 1,
          retryDelay: 1,
        }),
      ]),
    ).rejects.toThrow(/could not initialize the "broken" data source/);
  });

  test('two data sources with one name fail boot', async () => {
    await expect(
      boot([TypeOrmModule.forRoot(sqlite()), TypeOrmModule.forRoot(sqlite())]),
    ).rejects.toThrow(/"default" is registered twice/);
  });

  test('forRootAsync: useFactory with inject, useClass, and a dataSourceFactory', async () => {
    class Config {
      readonly options = sqlite();
    }
    @Module({ providers: [Config], exports: [Config] })
    class ConfigModule {}
    class AsyncOptions {
      createTypeOrmOptions(name?: string) {
        return { ...sqlite(), entities: [StoredFile], logging: name !== 'b' };
      }
    }
    let built = 0;
    const app = await boot([
      TypeOrmModule.forRootAsync({
        useFactory: (config: Config) => config.options,
        imports: [ConfigModule],
        inject: [Config],
        dataSourceFactory: (options) => {
          built++;

          return new DataSource(options);
        },
      }),
      TypeOrmModule.forRootAsync({ name: 'b', useClass: AsyncOptions }),
    ]);

    expect(built).toBe(1);
    expect(app.get(DataSource).isInitialized).toBe(true);
    expect(app.get(getDataSourceToken('b')).options.logging).toBe(false);
  });

  test('manualInitialization leaves initialize() to you', async () => {
    const app = await boot([TypeOrmModule.forRoot({ ...sqlite(), manualInitialization: true })]);

    expect(app.get(DataSource).isInitialized).toBe(false);
  });

  afterAll(async () => {
    while (apps.length) await apps.pop()!.close();
  });
});
