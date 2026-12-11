import { afterEach, describe, expect, test } from 'bun:test';
import { DataSource, EntitySchema } from 'typeorm';
import {
  BunSqliteDriver,
  Column,
  Entity,
  PrimaryGeneratedColumn,
  TypeOrmTransactionHost,
} from 'bunavel/typeorm';

// The query runner on bun:sqlite: transactions begun on it directly, re-initialization, and
// the shim's statement splitting.
type Row = { id: number; name: string };
const U = new EntitySchema<Row>({
  name: 'U',
  tableName: 'u',
  columns: { id: { type: 'int', primary: true, generated: true }, name: { type: 'varchar' } },
});
const sources: DataSource[] = [];

async function fresh(): Promise<{ ds: DataSource; host: TypeOrmTransactionHost }> {
  const ds = new DataSource({
    type: 'better-sqlite3',
    database: ':memory:',
    driver: BunSqliteDriver,
    entities: [U],
    synchronize: true,
  });

  await ds.initialize();
  sources.push(ds);

  return { ds, host: new TypeOrmTransactionHost('default', ds) };
}

const names = async (ds: DataSource) =>
  ((await ds.query('select name from u order by id')) as Row[]).map((r) => r.name);

afterEach(async () => {
  while (sources.length) {
    const ds = sources.pop()!;

    if (ds.isInitialized) await ds.destroy();
  }
});

describe('TypeORM query runner on bun:sqlite with turns', () => {
  test('a transaction begun on the runner waits for the turn in progress', async () => {
    const { ds, host } = await fresh();
    const tx = host.withTransaction(async () => {
      await ds.getRepository(U).save({ name: 'in-tx' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await ds.getRepository(U).save({ name: 'in-tx-2' });
      throw new Error('rollback');
    });

    await new Promise((resolve) => setTimeout(resolve, 5));
    const manual = (async () => {
      const runner = ds.createQueryRunner();

      await runner.startTransaction();
      await runner.manager.insert(U, { name: 'manual' });
      await runner.commitTransaction();
      await runner.release();
    })();
    const results = await Promise.allSettled([tx, manual]);

    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
    expect(await names(ds)).toEqual(['manual']);
    const driver = ds.driver as unknown as { databaseConnection: { inTransaction: boolean } };

    expect(driver.databaseConnection.inTransaction).toBe(false);
    await host.withTransaction(() => ds.getRepository(U).save({ name: 'after' }));
    expect(await names(ds)).toEqual(['manual', 'after']);
  });

  test('reads finishing while a manual transaction waits to begin do not end its turn', async () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    for (let round = 0; round < 40; round++) {
      const { ds, host } = await fresh();
      const repo = ds.getRepository(U);
      // Saves, reads and host transactions racing one manual transaction that rolls back.
      const ops = Array.from({ length: 12 }, (_, i) => {
        const rows = [`r${i}a`, `r${i}b`];
        const delay = sleep(Math.random() * 3);

        if (i === 11)
          return delay.then(async () => {
            const runner = ds.createQueryRunner();

            await runner.startTransaction();
            await runner.manager.insert(U, { name: rows[0]! });
            await sleep(Math.random() * 3);
            await runner.manager.insert(U, { name: rows[1]! });
            await runner.rollbackTransaction();

            return [];
          });

        if (i % 3 === 0) return delay.then(() => repo.count()).then(() => []);

        if (i % 3 === 1)
          return delay.then(() => repo.save(rows.map((name) => ({ name })))).then(() => rows);

        return delay
          .then(() =>
            host.withTransaction(async () => {
              await repo.save({ name: rows[0]! });
              await sleep(Math.random() * 3);
              await repo.insert({ name: rows[1]! });
            }),
          )
          .then(() => rows);
      });
      const written = (await Promise.all(ops)).flat();

      expect((await names(ds)).sort()).toEqual(written.sort());
      await ds.destroy();
      sources.pop();
    }
  });

  test('a manual transaction that fails to begin gives its turn back', async () => {
    const { ds } = await fresh();
    const runner = ds.createQueryRunner();

    // SQLite has no READ COMMITTED: TypeORM refuses it after the turn was taken.
    await expect(runner.startTransaction('READ COMMITTED')).rejects.toThrow(/not supported/);
    await ds.getRepository(U).save({ name: 'after' });
    expect(await names(ds)).toEqual(['after']);
  });

  test('qr.manager.transaction() inside a manual transaction is a savepoint in it', async () => {
    const { ds } = await fresh();
    const runner = ds.createQueryRunner();

    await runner.startTransaction();
    await runner.manager.insert(U, { name: 'outer' });
    await runner.manager
      .transaction(async (inner) => {
        await inner.insert(U, { name: 'inner' });
        throw new Error('roll back the savepoint');
      })
      .catch(() => {});
    await runner.manager.transaction((inner) => inner.insert(U, { name: 'kept' }));
    await runner.commitTransaction();
    expect(await names(ds)).toEqual(['outer', 'kept']);
    await ds.getRepository(U).save({ name: 'after' }); // the turn ended with the commit
    expect(await names(ds)).toEqual(['outer', 'kept', 'after']);
  });

  test('turns hold after destroy() and initialize()', async () => {
    const { ds, host } = await fresh();

    await ds.destroy();
    await ds.initialize();
    const tx = host.withTransaction(async () => {
      await ds.getRepository(U).save({ name: 'rolled back' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new Error('rollback');
    });

    await new Promise((resolve) => setTimeout(resolve, 5));
    const outside = ds.getRepository(U).save({ name: 'outside' });

    await Promise.allSettled([tx, outside]);
    expect(await names(ds)).toEqual(['outside']);
  });
});

describe('adapted decorators and the shim', () => {
  test('an undecorated subclass of an embeddable keeps its parent intact', async () => {
    class Address {
      @Column('varchar') street!: string;
    }
    class GeoAddress extends Address {}
    @Entity('emb_a')
    class A {
      @PrimaryGeneratedColumn() id!: number;
      @Column(() => GeoAddress) home!: GeoAddress;
    }
    @Entity('emb_b')
    class B {
      @PrimaryGeneratedColumn() id!: number;
      @Column(() => Address) work!: Address;
    }
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      driver: BunSqliteDriver,
      entities: [A, B],
    });

    await ds.initialize();
    sources.push(ds);
    const columns = (e: unknown) => ds.getMetadata(e as never).columns.map((c) => c.databaseName);

    expect(columns(A)).toEqual(['id', 'homeStreet']);
    expect(columns(B)).toEqual(['id', 'workStreet']);
  });

  test('prepare() takes a leading comment, a trigger, and trailing empty statements', () => {
    const db = new BunSqliteDriver(':memory:');

    db.exec('create table a (x); create table c (x)');
    expect(() =>
      db.prepare('-- audit\nCREATE TRIGGER t AFTER INSERT ON a BEGIN DELETE FROM c; END;; '),
    ).not.toThrow();
    expect(db.prepare('select 1 as one;;').all()).toEqual([{ one: 1 }]);
    expect(() => db.prepare('select 1;; select 2')).toThrow(/more than one statement/);
    db.close();
  });
});
