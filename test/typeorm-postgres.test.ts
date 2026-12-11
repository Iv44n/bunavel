import { afterAll, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { HealthCheckService, HealthModule, typeormCheck } from 'bunavel/health';
import { TypeOrmModule, getTransactionHostToken } from 'bunavel/typeorm';
import { DataSource } from 'typeorm';
import { Post, TagSchema, User } from './fixtures/typeorm/entities';
import { typeormSuite } from './fixtures/typeorm/suite';

/*
 * TypeORM's postgres driver (pg) on Bun, against a real Postgres:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 */
const PG_URL = process.env.TEST_PG_URL;

if (process.env.TEST_REQUIRE_SERVICES && !PG_URL)
  throw new Error('TEST_PG_URL is required when TEST_REQUIRE_SERVICES is set');

const quiet = { debug() {}, warn() {}, error() {}, log() {} };

describe.skipIf(!PG_URL)('TypeORM on Postgres (TEST_PG_URL)', () => {
  typeormSuite(
    'TypeOrmModule on Postgres (pg)',
    () => ({ type: 'postgres', url: PG_URL!, synchronize: true }),
    (ds) => ds.query('truncate to_posts, to_tags, to_users restart identity cascade'),
    { singleConnection: false },
  );

  test('isolation level reaches Postgres; a bad URL fails boot', async () => {
    @Module({
      imports: [
        TypeOrmModule.forRoot({
          type: 'postgres',
          url: PG_URL!,
          entities: [User, Post, TagSchema],
        }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    await app.init();
    const host = app.get(getTransactionHostToken());
    const level = await host.withTransaction({ isolationLevel: 'SERIALIZABLE' }, async () => {
      const [row] = await host.tx.query(`select current_setting('transaction_isolation') as level`);

      return row.level;
    });

    expect(level).toBe('serializable');
    await app.close();

    @Module({
      imports: [
        TypeOrmModule.forRoot({
          name: 'gone',
          type: 'postgres',
          url: 'postgres://nobody@127.0.0.1:1/none',
        }),
      ],
    })
    class Broken {}
    await expect(Bunavel.create(Broken)).rejects.toThrow(
      /could not initialize the "gone" data source/,
    );
  });

  test('typeormCheck() reports a destroyed data source down', async () => {
    @Module({
      imports: [
        TypeOrmModule.forRoot({ type: 'postgres', url: PG_URL! }),
        HealthModule.forRoot({ cacheTtl: 0, details: true, logger: quiet }),
      ],
    })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    await app.init();
    await app.get(DataSource).destroy();
    const down = await app
      .get(HealthCheckService)
      .check([typeormCheck(), typeormCheck({ dataSource: 'nope' })]);

    expect(down.status).toBe('error');
    expect(Object.keys(down.error ?? {}).sort()).toEqual(['typeorm', 'typeorm:nope']);
    await app.close();
  });

  afterAll(async () => {
    const ds = new DataSource({ type: 'postgres', url: PG_URL! });

    await ds.initialize();
    await ds.query('drop table if exists to_posts, to_tags, to_users cascade');
    await ds.destroy();
  });
});
