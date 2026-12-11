import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import mongoose, { type Connection } from 'mongoose';
import { Bunavel, Injectable, Module, type Application, type Class } from 'bunavel';
import { HealthCheckService, HealthModule, mongooseCheck } from 'bunavel/health';
import {
  InjectModel,
  MongooseModule,
  TransactionFinishedError,
  TransactionsUnsupportedError,
  getTransactionHostToken,
  getConnectionToken,
  getModelToken,
  type MongooseOptionsFactory,
} from 'bunavel/mongoose';
import type { Model } from 'mongoose';
import { Cat, models, Owner, Shelter } from './fixtures/mongoose/cats';

/*
 * Against a real MongoDB, a replica set (transactions need one; a single node is enough):
 *   TEST_MONGO_URL=mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true
 */
const MONGO_URL = process.env.TEST_MONGO_URL;
// A standalone mongod, for the error a transaction gets there (optional).
const STANDALONE_URL = process.env.TEST_MONGO_STANDALONE_URL;

if (process.env.TEST_REQUIRE_SERVICES && !STANDALONE_URL)
  throw new Error('TEST_MONGO_STANDALONE_URL is required when TEST_REQUIRE_SERVICES is set');

if (process.env.TEST_REQUIRE_SERVICES && !MONGO_URL)
  throw new Error('TEST_MONGO_URL is required when TEST_REQUIRE_SERVICES is set');

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
const DB = `bunavel_${run}`;
const LOGS = `bunavel_logs_${run}`;
const quiet = { debug() {}, warn() {}, error() {}, log() {} };
const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

const root = (options: Parameters<typeof MongooseModule.forRoot>[1] = {}) =>
  MongooseModule.forRoot(MONGO_URL!, { dbName: DB, ...options });

class Logs {
  @InjectModel('Entry', 'logs') readonly entries!: Model<{ text: string }>;
}

describe.skipIf(!MONGO_URL)('MongooseModule on MongoDB (TEST_MONGO_URL)', () => {
  afterEach(async () => {
    while (apps.length) {
      const app = apps.pop()!;
      const connection = app.get(getConnectionToken());

      if (connection.readyState === 1) await connection.db!.dropDatabase();

      await app.close();
    }
  });

  afterAll(async () => {
    const connection = await mongoose.createConnection(MONGO_URL!, { dbName: LOGS }).asPromise();

    await connection.db!.dropDatabase();
    await connection.close();
  });

  test('forRoot and forFeature: models, @Schema classes, methods, virtuals and populate', async () => {
    const app = await boot([root(), MongooseModule.forFeature(models)], [Shelter]);
    const { cats, owners, connection } = app.get(Shelter);

    expect(connection).toBe(app.get(getConnectionToken()));
    expect(connection.readyState).toBe(1);
    expect(cats).toBe(app.get(getModelToken<Model<Cat>>(Cat.name)));
    const owner = await owners.create({ name: '  ada  ' });

    expect(owner.name).toBe('ada'); // trim, from the inherited @Prop
    expect(owner.get('createdAt')).toBeInstanceOf(Date); // @Schema({ timestamps })
    const cat = await cats.create({ name: 'tom', age: 3, tags: ['grey'], owner: owner._id });

    expect(cat.greet()).toBe('meow, I am tom');
    expect(cat.label).toBe('tom (3)');
    expect(cats.collection.collectionName).toBe('bunavel_cats');
    const found = await cats.findOne({ name: 'tom' }).populate<{ owner: Owner }>('owner');

    expect(found!.owner.name).toBe('ada');
    await expect(cats.create({ name: 'neg', age: -1 })).rejects.toThrow(/minimum/);
  });

  test('@Transactional commits and rolls back with no session passed', async () => {
    const app = await boot([root(), MongooseModule.forFeature(models)], [Shelter]);
    const svc = app.get(Shelter);

    await svc.adopt('tom', 'ada');
    await expect(svc.adopt('felix', 'bob', true)).rejects.toThrow('adoption refused');
    expect(await svc.ownerNames()).toEqual(['ada']);
    expect((await svc.cats.find()).map((c) => c.name)).toEqual(['tom']);
    expect((await svc.owners.findOne({ name: 'ada' }))!.cats).toBe(1);
  });

  test('concurrent transactions are isolated; requiresNew commits on its own', async () => {
    const app = await boot([root(), MongooseModule.forFeature(models)], [Shelter]);
    const svc = app.get(Shelter);
    const results = await Promise.allSettled([
      svc.adopt('a', 'a'),
      svc.adopt('b', 'b', true),
      svc.adopt('c', 'c'),
    ]);

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    await expect(svc.adoptWithLog('x')).rejects.toThrow('rolled back');
    expect(await svc.ownerNames()).toEqual(['a', 'c', 'log x']);
  });

  test('host.session, afterCommit, joins, and no nested propagation', async () => {
    const app = await boot([root(), MongooseModule.forFeature(models)], [Shelter]);
    const { host, owners } = app.get(Shelter);
    const fired: string[] = [];
    let late!: Promise<unknown[]>;
    const ended = Promise.withResolvers<void>();

    expect(host.session).toBeUndefined();
    await host.withTransaction(async () => {
      const session = host.session!;

      expect(session.inTransaction()).toBe(true);
      await host.withTransaction(async () => expect(host.session).toBe(session)); // joins
      await owners.create([{ name: 'a' }]);
      await host.afterCommit(() => void fired.push('commit'));
      expect(fired).toEqual([]);
      // Work left running: it looks again once the transaction has ended.
      late = (async () => {
        await ended.promise;

        return [host.isTransactionActive(), await host.afterCommit(() => {}).catch((e) => e)];
      })();
    });
    ended.resolve();
    expect(fired).toEqual(['commit']);
    const [active, error] = await late;

    expect(active).toBe(false);
    expect(error).toBeInstanceOf(TransactionFinishedError);
    await host
      .withTransaction(async () => {
        await host.afterCommit(() => void fired.push('aborted'));
        throw new Error('abort');
      })
      .catch(() => {});
    expect(fired).toEqual(['commit']);
    await expect(
      host.withTransaction({ propagation: 'nested' as never }, async () => {}),
    ).rejects.toThrow(/no savepoints/);
  });

  test('two connections: models per connection, forRootAsync useFactory and useClass', async () => {
    @Injectable()
    class LogsOptions implements MongooseOptionsFactory {
      createMongooseOptions(name?: string) {
        return { uri: MONGO_URL!, dbName: name === 'logs' ? LOGS : 'wrong' };
      }
    }
    const app = await boot(
      [
        MongooseModule.forRootAsync({ useFactory: () => ({ uri: MONGO_URL!, dbName: DB }) }),
        MongooseModule.forRootAsync({ connectionName: 'logs', useClass: LogsOptions }),
        MongooseModule.forFeature(models),
        MongooseModule.forFeature(
          [{ name: 'Entry', schema: new mongoose.Schema({ text: String }) }],
          'logs',
        ),
      ],
      [Shelter, Logs],
    );
    const logs: Connection = app.get(getConnectionToken('logs'));

    expect(logs.name).toBe(LOGS);
    expect(app.get(getConnectionToken()).name).toBe(DB);
    await app.get(Logs).entries.create({ text: 'hello' });
    expect(await logs.db!.collection('entries').countDocuments()).toBe(1);
    expect(await app.get(Shelter).owners.countDocuments()).toBe(0);
  });

  test('a bad URI fails boot naming the connection; duplicate names fail boot', async () => {
    await expect(
      boot([
        MongooseModule.forRoot('mongodb://127.0.0.1:1/none', {
          connectionName: 'gone',
          serverSelectionTimeoutMS: 200,
        }),
      ]),
    ).rejects.toThrow(/could not connect the "gone" connection/);
    await expect(boot([root(), root()])).rejects.toThrow(/"default" is registered twice/);
  });

  test('mongooseCheck() is up; on close the connection is destroyed', async () => {
    const app = await boot([
      root(),
      HealthModule.forRoot({ cacheTtl: 0, details: true, logger: quiet }),
    ]);
    const health = app.get(HealthCheckService);

    expect((await health.check([mongooseCheck()])).status).toBe('ok');
    const missing = await health.check([mongooseCheck({ connection: 'nope' })]);

    expect(Object.keys(missing.error ?? {})).toEqual(['mongoose:nope']);
    const connection = app.get(getConnectionToken());

    await connection.db!.dropDatabase();
    apps.pop();
    await app.close();
    expect(connection.readyState).toBe(0);
    expect(mongoose.connections).not.toContain(connection);
  });
});

describe.skipIf(!MONGO_URL)('MongooseModule across connections (TEST_MONGO_URL)', () => {
  afterEach(async () => {
    while (apps.length) {
      const app = apps.pop()!;

      for (const name of [undefined, 'logs'])
        await app.get(getConnectionToken(name)).db?.dropDatabase();

      await app.close();
    }
  });

  test("a model of another connection can't join a transaction: pass { session: null }", async () => {
    const app = await boot(
      [
        root(),
        MongooseModule.forRoot(MONGO_URL!, { dbName: LOGS, connectionName: 'logs' }),
        MongooseModule.forFeature(
          [{ name: 'Entry', schema: new mongoose.Schema({ text: String }) }],
          'logs',
        ),
      ],
      [Logs],
    );
    const { entries } = app.get(Logs);
    const host = app.get(getTransactionHostToken());

    await expect(host.withTransaction(() => entries.create([{ text: 'x' }]))).rejects.toThrow(
      /same MongoClient/,
    );
    await host.withTransaction(() => entries.create([{ text: 'outside' }], { session: null }));
    expect(await entries.countDocuments()).toBe(1);
  });
});

describe.skipIf(!STANDALONE_URL)(
  'MongooseModule on a standalone mongod (TEST_MONGO_STANDALONE_URL)',
  () => {
    test('a transaction fails with TransactionsUnsupportedError', async () => {
      @Module({ imports: [MongooseModule.forRoot(STANDALONE_URL!, { dbName: DB })] })
      class AppModule {}
      const app = await Bunavel.create(AppModule);
      const connection = app.get(getConnectionToken());

      try {
        const Thing = connection.model('Thing', new mongoose.Schema({ x: Number }));

        await expect(
          app.get(getTransactionHostToken()).withTransaction(() => Thing.create([{ x: 1 }])),
        ).rejects.toBeInstanceOf(TransactionsUnsupportedError);
      } finally {
        await connection.db?.dropDatabase();
        await app.close();
      }
    });
  },
);
