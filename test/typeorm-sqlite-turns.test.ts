import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { HealthCheckService, HealthModule, typeormCheck } from 'bunavel/health';
import {
  AcquireTimeoutError,
  BunSqliteDriver,
  Column,
  Entity,
  InjectRepository,
  InjectTransactionHost,
  PrimaryGeneratedColumn,
  RelationId,
  Tree,
  TreeChildren,
  TreeParent,
  TypeOrmModule,
  TypeOrmTransactionHost,
  Unique,
  getDataSourceToken,
  getTransactionHostToken,
  ManyToOne,
} from 'bunavel/typeorm';
import { DataSource, TreeRepository, type Repository } from 'typeorm';

// SQLite (bun:sqlite) has one connection: turns, timeouts, and what the shim refuses.
const dir = mkdtempSync(join(tmpdir(), 'bunavel-typeorm-turns-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;
const file = () => join(dir, `db-${++files}.sqlite`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Name {
  @Column('varchar') first!: string;
  @Column('varchar') last!: string;
}

@Entity('tt_people')
@Unique((p: Person) => [p.nick])
class Person {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') nick!: string;
  @Column(() => Name) name!: Name; // embedded: its columns come from Name
  @ManyToOne(() => Person, { nullable: true }) boss?: Person | null;
  @RelationId((p: Person) => p.boss) bossId?: number | null;
}

@Entity('tt_nodes')
@Tree('closure-table')
class Node {
  @PrimaryGeneratedColumn() id!: number;
  @Column('varchar') label!: string;
  @TreeChildren() children!: Node[];
  @TreeParent() parent?: Node;
}

class People {
  @InjectRepository(Person) readonly people!: Repository<Person>;
  @InjectRepository(Node) readonly nodes!: Repository<Node>;
  @InjectTransactionHost() readonly host!: TypeOrmTransactionHost;
}

const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const person = (nick: string) => ({ nick, name: { first: nick, last: 'x' } });
const root = (extra = {}) =>
  TypeOrmModule.forRoot({
    type: 'better-sqlite3',
    database: file(),
    synchronize: true,
    autoLoadEntities: true,
    ...extra,
  });
const feature = TypeOrmModule.forFeature([Person, Node]);

describe('TypeORM on bun:sqlite: turns on the one connection', () => {
  test('writes from outside a transaction wait for it, and are not rolled back with it', async () => {
    const app = await boot([root(), feature], [People]);
    const { people, host } = app.get(People);
    const plain = Promise.all(['p1', 'p2', 'p3'].map((n) => people.save(person(n))));
    const tx = host.withTransaction(async () => {
      await people.save(person('in-tx'));
      await sleep(20);
      await people.save(person('in-tx-2'));
      throw new Error('must roll back');
    });
    const more = (async () => {
      await sleep(5);

      return people.save(person('during'));
    })();
    const results = await Promise.allSettled([plain, tx, more]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    const nicks = (await people.find({ order: { nick: 'ASC' } })).map((p) => p.nick);

    expect(nicks).toEqual(['during', 'p1', 'p2', 'p3']);
  });

  test('many writes and transactions at once: nothing lost, nothing half applied', async () => {
    const app = await boot([root(), feature], [People]);
    const { people, host } = app.get(People);
    const ops = Array.from({ length: 30 }, (_, i) =>
      i % 3 === 0
        ? host.withTransaction(async () => {
            await people.save(person(`t${i}a`));
            await sleep(1);
            await people.save(person(`t${i}b`));

            if (i % 2) throw new Error('rollback');
          })
        : people.save([person(`s${i}a`), person(`s${i}b`)]),
    );
    const results = await Promise.allSettled(ops);
    const expected = results.flatMap((r, i) =>
      r.status === 'fulfilled'
        ? [i % 3 === 0 ? `t${i}a` : `s${i}a`, i % 3 === 0 ? `t${i}b` : `s${i}b`]
        : [],
    );
    const nicks = (await people.find()).map((p) => p.nick).sort();

    expect(nicks).toEqual(expected.sort());
  });

  test('withTransaction inside withoutTransaction inside a transaction throws', async () => {
    const app = await boot([root(), feature], [People]);
    const { host } = app.get(People);

    await host.withTransaction(async () => {
      await expect(
        host.withoutTransaction(() => host.withTransaction(async () => {})),
      ).rejects.toThrow(/inside withoutTransaction\(\) can't run on SQLite/);
      expect(host.withoutTransaction(() => host.isTransactionActive())).toBe(false);
    });
  });

  test('acquireTimeout fails a transaction that waits too long; the next ones go on', async () => {
    const app = await boot([root({ acquireTimeout: 50 }), feature], [People]);
    const { people, host } = app.get(People);
    const stuck = Promise.withResolvers<void>();
    const first = host.withTransaction(async () => {
      await people.save(person('first'));
      await stuck.promise;
    });

    await sleep(5);
    await expect(host.withTransaction(async () => {})).rejects.toBeInstanceOf(AcquireTimeoutError);
    await expect(people.save(person('outside'))).rejects.toBeInstanceOf(AcquireTimeoutError);
    stuck.resolve();
    await first;
    await host.withTransaction(() => people.save(person('after')));
    expect((await people.find()).map((p) => p.nick).sort()).toEqual(['after', 'first']);
  });

  test('a custom repository from extend() joins the transaction', async () => {
    const app = await boot([root(), feature], [People]);
    const { people, host } = app.get(People);
    const custom = people.extend({
      add(this: Repository<Person>, nick: string) {
        return this.save(person(nick));
      },
    });

    await host
      .withTransaction(async () => {
        await custom.add('ext');
        throw new Error('abort');
      })
      .catch(() => {});
    expect(await custom.count()).toBe(0);
  });
});

describe('TypeORM on bun:sqlite: entities and registration', () => {
  test('embedded columns, RelationId, Unique and tree repositories', async () => {
    const app = await boot([root(), feature], [People]);
    const { people, nodes } = app.get(People);
    const boss = await people.save(person('boss'));

    await people.save({ ...person('ada'), boss });
    const ada = await people.findOneByOrFail({ nick: 'ada' });

    expect(ada.name).toEqual({ first: 'ada', last: 'x' });
    expect(ada.bossId).toBe(boss.id);
    await expect(people.save(person('ada'))).rejects.toThrow(/UNIQUE/);
    expect(nodes).toBeInstanceOf(TreeRepository);
    const top = await nodes.save({ label: 'top' });

    await nodes.save({ label: 'leaf', parent: top });
    const trees = await (nodes as TreeRepository<Node>).findTrees();

    expect(trees.map((t) => [t.label, t.children.map((c) => c.label)])).toEqual([
      ['top', ['leaf']],
    ]);
  });

  test('autoLoadEntities: an entities map is kept; each app gets its own forFeature() entities', async () => {
    const a = await boot([root({ entities: { Node } }), TypeOrmModule.forFeature([Person])]);
    const tables = (ds: DataSource) => ds.entityMetadatas.map((m) => m.tableName).sort();

    expect(tables(a.get(DataSource))).toContain('tt_nodes');
    expect(tables(a.get(DataSource))).toContain('tt_people');
    const b = await boot([root()]);

    expect(tables(b.get(DataSource))).toEqual([]);
  });

  test('a duplicate name or a failed data source destroys those already initialized', async () => {
    const built: DataSource[] = [];
    const tracked = () =>
      TypeOrmModule.forRootAsync({
        useFactory: () => ({ type: 'better-sqlite3', database: file() }),
        dataSourceFactory: (options) => {
          const ds = new DataSource(options);

          built.push(ds);

          return ds;
        },
      });

    await expect(boot([tracked(), tracked()])).rejects.toThrow(/registered twice/);
    await expect(
      boot([
        tracked(),
        TypeOrmModule.forRoot({
          name: 'broken',
          type: 'better-sqlite3',
          database: join(dir, 'missing', 'x.sqlite'),
          fileMustExist: true,
        }),
      ]),
    ).rejects.toThrow(/"broken" data source/);
    expect(built.length).toBeGreaterThan(0);
    expect(built.filter((ds) => ds.isInitialized)).toEqual([]);
  });

  test('BunSqliteDriver refuses several statements in one prepare, and the SQLCipher key', async () => {
    const db = new BunSqliteDriver(':memory:');

    expect(() => db.prepare('select 1; select 2')).toThrow(/more than one statement/);
    expect(db.prepare("select ';' as s; -- trailing comment").all()).toEqual([{ s: ';' }]);
    db.exec('create table t (a); create table u (b)'); // exec runs several
    db.close();
    await expect(boot([root({ key: 'secret' })])).rejects.toThrow(/SQLCipher/);
  });

  test('typeormCheck() takes the query to run', async () => {
    const app = await boot([
      root(),
      HealthModule.forRoot({
        cacheTtl: 0,
        details: true,
        logger: false,
      }),
    ]);
    const health = app.get(HealthCheckService);

    expect((await health.check([typeormCheck({ query: 'select 2' })])).status).toBe('ok');
    expect((await health.check([typeormCheck({ query: 'select nope' })])).status).toBe('error');
    expect(app.get(getDataSourceToken())).toBe(app.get(getTransactionHostToken()).dataSource);
  });
});
