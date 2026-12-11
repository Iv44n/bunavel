import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import mongoose, { type Connection, type Model } from 'mongoose';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  InjectModel,
  MongooseModule,
  Transactional,
  getConnectionManagerToken,
  getConnectionToken,
  getModelToken,
  getTransactionHostToken,
} from 'bunavel/mongoose';

/*
 * MongooseTransactionHost against a replica set:
 *   TEST_MONGO_URL=mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true
 */
const MONGO_URL = process.env.TEST_MONGO_URL;

if (process.env.TEST_REQUIRE_SERVICES && !MONGO_URL)
  throw new Error('TEST_MONGO_URL is required when TEST_REQUIRE_SERVICES is set');

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-10);
const DB = `bunavel_tx_${run}`;
const LOGS = `bunavel_txlogs_${run}`;
const Item = new mongoose.Schema({ x: Number, tag: String });

type ItemModel = Model<{ x: number; tag?: string }>;
const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return app;
}

const items = () => [
  MongooseModule.forRoot(MONGO_URL!, { dbName: DB }),
  MongooseModule.forFeature([{ name: 'Item', schema: Item }]),
];

/** A driver error the transaction is retried for. */
function transient(): Error {
  const error = new mongoose.mongo.MongoServerError({ message: 'simulated transient error' });

  error.addErrorLabel('TransientTransactionError');

  return error;
}

class Logs {
  @InjectModel('Item', 'logs') readonly items!: ItemModel;

  @Transactional('logs')
  async write(tag: string, fail = false) {
    await this.items.create([{ x: 1, tag }]);

    if (fail) throw new Error('abort');
  }
}

describe.skipIf(!MONGO_URL)('MongooseTransactionHost (TEST_MONGO_URL)', () => {
  afterEach(async () => {
    while (apps.length) {
      const app = apps.pop()!;

      for (const name of [undefined, 'logs']) {
        let connection: Connection | undefined;

        try {
          connection = app.get(getConnectionToken(name));
        } catch {
          continue; // not registered in this app
        }

        if (connection.readyState === 1) await connection.db!.dropDatabase();
      }

      await app.close();
    }
  });

  afterAll(async () => {
    const connection = await mongoose.createConnection(MONGO_URL!).asPromise();

    for (const db of [DB, LOGS]) await connection.useDb(db).dropDatabase();

    await connection.destroy();
  });

  test('a retried transaction saves documents loaded or built outside it', async () => {
    const app = await boot(items());
    const model = app.get(getModelToken<ItemModel>('Item'));
    const host = app.get(getTransactionHostToken());

    await model.createCollection();
    const loaded = await model.create({ x: 0, tag: 'loaded' });

    loaded.x = 2;
    const fresh = new model({ x: 9, tag: 'fresh' });
    let attempts = 0;
    const fired: number[] = [];

    await host.withTransaction(async () => {
      attempts++;
      const attempt = attempts;

      await host.afterCommit(() => void fired.push(attempt)); // the retried attempt's is dropped
      await loaded.save();
      await fresh.save();

      if (attempts === 1) throw transient();
    });
    expect(attempts).toBe(2);
    expect(fired).toEqual([2]);
    expect((await model.findById(loaded._id))!.x).toBe(2);
    expect(await model.countDocuments({ tag: 'fresh' })).toBe(1);
    loaded.x = 3; // the session is taken back: a later save runs on its own
    await loaded.save();
    expect((await model.findById(loaded._id))!.x).toBe(3);
  });

  test('work left running after the transaction runs outside it', async () => {
    const app = await boot(items());
    const model = app.get(getModelToken<ItemModel>('Item'));
    const host = app.get(getTransactionHostToken());

    await model.createCollection();
    const ended = Promise.withResolvers<void>();
    let late!: Promise<unknown>;

    await host.withTransaction(async () => {
      late = (async () => {
        await ended.promise;
        await model.create([{ x: 1, tag: 'late' }]); // the ended session would throw

        return [host.isTransactionActive(), host.session];
      })();
    });
    ended.resolve();
    expect(await late).toEqual([false, undefined]);
    // A transaction started from there is a new one, not the ended one.
    expect(await model.countDocuments({ tag: 'late' })).toBe(1);
  });

  test('withoutTransaction() writes on its own; a manual abort skips afterCommit', async () => {
    const app = await boot(items());
    const model = app.get(getModelToken<ItemModel>('Item'));
    const host = app.get(getTransactionHostToken());

    await model.createCollection();
    await host
      .withTransaction(async () => {
        await model.create([{ x: 1, tag: 'in' }]);
        await host.withoutTransaction(async () => {
          expect(host.session).toBeUndefined();
          await model.create([{ x: 1, tag: 'out' }]);
        });
        throw new Error('rollback');
      })
      .catch(() => {});
    expect((await model.find()).map((d) => d.tag)).toEqual(['out']);
    let fired = false;

    await host.withTransaction(async () => {
      await model.create([{ x: 1, tag: 'aborted' }]);
      await host.afterCommit(() => void (fired = true));
      await host.session!.abortTransaction();
    });
    expect(fired).toBe(false);
    expect(await model.countDocuments({ tag: 'aborted' })).toBe(0);
  });

  test('a commit of your own still runs afterCommit; late work starts a new transaction', async () => {
    const app = await boot(items());
    const model = app.get(getModelToken<ItemModel>('Item'));
    const host = app.get(getTransactionHostToken());

    await model.createCollection();
    let fired = false;

    await host.withTransaction(async () => {
      await model.create([{ x: 1, tag: 'committed' }]);
      await host.afterCommit(() => void (fired = true));
      await host.session!.commitTransaction();
    });
    expect(fired).toBe(true);
    const ended = Promise.withResolvers<void>();
    let late!: Promise<unknown>;

    await host.withTransaction(async () => {
      late = (async () => {
        await ended.promise;

        // The frame it was started in has ended: this is a transaction of its own.
        return host.withTransaction(async () => {
          await model.create([{ x: 1, tag: 'late tx' }]);

          return host.session?.inTransaction();
        });
      })();
    });
    ended.resolve();
    expect(await late).toBe(true);
    expect(await model.countDocuments({ tag: 'late tx' })).toBe(1);
  });

  test('a document follows the context of each save, not the transaction it was first saved in', async () => {
    const app = await boot(items());
    const model = app.get(getModelToken<ItemModel>('Item'));
    const host = app.get(getTransactionHostToken());
    const connection = app.get(getConnectionToken());

    await model.createCollection();
    const stored = async (id: unknown) => (await model.findById(id).lean())?.x;
    // A no-op save() attaches the document to the transaction without writing (so no lock).
    const outside = await model.create({ x: 0, tag: 'outside' });

    await host
      .withTransaction(async () => {
        await outside.save();
        await host.withoutTransaction(async () => {
          outside.x = 2;
          await outside.save(); // detached: its own write
        });
        throw new Error('abort');
      })
      .catch(() => {});
    expect(await stored(outside._id)).toBe(2);
    // The same with a transaction of its own (requiresNew) that commits.
    const separate = await model.create({ x: 0, tag: 'separate' });

    await host
      .withTransaction(async () => {
        await separate.save();
        await host.withTransaction({ propagation: 'requiresNew' }, async () => {
          separate.x = 3;
          await separate.save(); // moved to the new transaction, which commits
        });
        throw new Error('abort');
      })
      .catch(() => {});
    expect(await stored(separate._id)).toBe(3);
    // A session the caller set on the document is theirs: the host transaction leaves it.
    const own = await model.create({ x: 0, tag: 'own' });
    const session = await connection.startSession();

    try {
      own.$session(session);
      await host
        .withTransaction(async () => {
          own.x = 4;
          await own.save();
          throw new Error('abort');
        })
        .catch(() => {});
      expect(own.$session()).toBe(session);
      expect(await stored(own._id)).toBe(4); // written in the caller's session, not rolled back
    } finally {
      own.$session(null);
      await session.endSession();
    }

    // save({ session: null }) inside a transaction stays out of it.
    const out = new model({ x: 5, tag: 'out' });

    await host
      .withTransaction(async () => {
        await out.save({ session: null });
        throw new Error('abort');
      })
      .catch(() => {});
    expect(await model.countDocuments({ tag: 'out' })).toBe(1);
  });

  test('driver options reach the transaction; options on a joining call are refused', async () => {
    const app = await boot(items());
    const host = app.get(getTransactionHostToken());
    const concern = await host.withTransaction(
      { options: { writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } } },
      async () =>
        (host.session as unknown as { transaction: { options: unknown } }).transaction.options,
    );

    expect(concern).toMatchObject({
      writeConcern: { w: 'majority' },
      readConcern: { level: 'snapshot' },
    });
    await host.withTransaction(async () => {
      await expect(
        host.withTransaction({ options: { writeConcern: { w: 1 } } }, async () => {}),
      ).rejects.toThrow(/joins the one in progress/);
    });
  });

  test('@Transactional on a named connection uses that connection', async () => {
    const app = await boot(
      [
        ...items(),
        MongooseModule.forRoot(MONGO_URL!, { dbName: LOGS, connectionName: 'logs' }),
        MongooseModule.forFeature([{ name: 'Item', schema: Item }], 'logs'),
      ],
      [Logs],
    );
    const logs = app.get(Logs);

    await logs.items.createCollection();
    await logs.write('kept');
    await expect(logs.write('dropped', true)).rejects.toThrow('abort');
    expect((await logs.items.find()).map((d) => d.tag)).toEqual(['kept']);
    expect(await app.get(getModelToken<ItemModel>('Item')).countDocuments()).toBe(0);
  });

  test("the health ping passes the check's signal to the driver", async () => {
    const app = await boot(items());
    const connection = app.get(getConnectionToken());
    const command = connection.db!.command.bind(connection.db!);
    let seen: unknown;

    connection.db!.command = ((cmd: object, options?: { signal?: AbortSignal }) => {
      seen = options?.signal;

      return command(cmd, options);
    }) as never;
    const signal = new AbortController().signal;

    await app.get(getConnectionManagerToken()).ping(signal);
    expect(seen).toBe(signal);
  });
});
