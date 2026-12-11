import { afterEach, describe, expect, test } from 'bun:test';
import mongoose, { type Model } from 'mongoose';
import { Bunavel, Injectable, Module, type Application, type Class } from 'bunavel';
import { HealthCheckService, HealthModule, mongooseCheck } from 'bunavel/health';
import {
  InjectModel,
  MongooseModule,
  Prop,
  Schema,
  SchemaFactory,
  getConnectionToken,
  getModelToken,
  type MongooseOptionsFactory,
} from 'bunavel/mongoose';
import { CatSchema } from './fixtures/mongoose/cats';

// No server needed: schemas, registration and models compile on a lazy connection.
const NOWHERE = 'mongodb://127.0.0.1:1/none';
const lazy = (extra = {}) => ({ lazyConnection: true, serverSelectionTimeoutMS: 50, ...extra });
const apps: Application[] = [];

async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
  @Module({ imports: imports as Class[], providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('@Schema, @Prop and SchemaFactory', () => {
  test('the schema of a class is built from @Prop() and @Schema()', () => {
    const own = Object.keys(CatSchema.paths).filter((p) => p !== '__v' && p !== '_id');

    expect(own.sort()).toEqual(['age', 'name', 'owner', 'tags']);
    expect(CatSchema.get('collection')).toBe('bunavel_cats');
    expect(CatSchema.path('name').isRequired).toBe(true);
  });

  test("a subclass's @Prop() replaces the inherited one; a nested type is a subdocument", () => {
    class Base {
      @Prop({ type: String, required: true }) code!: string;
    }
    @Schema()
    class Child extends Base {
      @Prop({ type: Number }) override code: never = undefined as never;
      @Prop({ type: { street: String } }) address?: { street: string };
    }
    const schema = SchemaFactory.createForClass(Child);

    expect(schema.path('code').instance).toBe('Number');
    expect(schema.path('code').isRequired).toBeFalsy();
    expect(schema.path('address').instance).toBe('Embedded');
  });

  test('an options object without a type is refused; a custom typeKey is honoured', () => {
    class NoType {
      @Prop({ required: true } as never) name!: string;
    }
    expect(() => SchemaFactory.createForClass(NoType)).toThrow(/NoType.name needs a type/);
    @Schema({ typeKey: '$type' })
    class Custom {
      @Prop({ $type: String } as never) name!: string;
    }
    expect(SchemaFactory.createForClass(Custom).path('name').instance).toBe('String');
    class Bare {}
    expect(() => SchemaFactory.createForClass(Bare)).toThrow(/no @Schema\(\) or @Prop\(\)/);
  });
});

const animal = new mongoose.Schema({ name: String }, { discriminatorKey: 'kind' });
const dog = new mongoose.Schema({ barks: Boolean });

class Zoo {
  @InjectModel('Animal') readonly animals!: Model<{ name: string }>;
  @InjectModel('Dog') readonly dogs!: Model<{ name: string; barks: boolean }>;
}

describe('MongooseModule registration (lazy, no server)', () => {
  test('forRoot and forRootAsync refuse bad options where they are called, or at boot', async () => {
    expect(() => MongooseModule.forRoot('')).toThrow(/uri must be/);
    expect(() => MongooseModule.forRoot('mongodb://x', { retryAttempts: -1 })).toThrow(
      /retryAttempts/,
    );
    expect(() => MongooseModule.forRootAsync({})).toThrow(/exactly one of useFactory/);
    await expect(
      boot([MongooseModule.forRootAsync({ useFactory: () => ({}) as never })]),
    ).rejects.toThrow(/uri must be/);
  });

  test('discriminators are injectable, and listing one again reuses it', async () => {
    const models = [
      { name: 'Dog', schema: dog },
      { name: 'Animal', schema: animal, discriminators: [{ name: 'Dog', schema: dog }] },
    ];
    const app = await boot(
      [MongooseModule.forRoot(NOWHERE, lazy()), MongooseModule.forFeature(models)],
      [Zoo],
    );
    const { animals, dogs } = app.get(Zoo);

    expect(animals.discriminators?.Dog).toBe(dogs);
    expect(new dogs({ name: 'rex', barks: true }).get('kind')).toBe('Dog');
  });

  test('a base compiled first gets the discriminators declared later, in either order', async () => {
    const withDog = [
      { name: 'Animal', schema: animal, discriminators: [{ name: 'Dog', schema: dog }] },
    ];

    for (const order of [
      [
        MongooseModule.forFeature([{ name: 'Animal', schema: animal }]),
        MongooseModule.forFeature(withDog),
      ],
      [
        MongooseModule.forFeature(withDog),
        MongooseModule.forFeature([{ name: 'Animal', schema: animal }]),
      ],
    ]) {
      const app = await boot(
        [MongooseModule.forRoot(NOWHERE, lazy()), ...order, MongooseModule.forFeature(withDog)],
        [Zoo],
      );

      expect(app.get(Zoo).animals.discriminators?.Dog).toBe(app.get(Zoo).dogs);
      await app.close();
      apps.pop();
    }
  });

  test("a feature module's exports include its discriminators", async () => {
    @Module({
      imports: [
        MongooseModule.forFeature([
          { name: 'Animal', schema: animal, discriminators: [{ name: 'Dog', schema: dog }] },
        ]),
      ],
      providers: [Zoo],
      exports: [Zoo],
    })
    class ZooModule {}
    const app = await boot([MongooseModule.forRoot(NOWHERE, lazy()), ZooModule]);

    expect(app.get(Zoo).dogs.modelName).toBe('Dog');
  });

  test('a model is compiled once per connection; another schema under its name warns', async () => {
    const warnings: string[] = [];
    const onWarning = (w: Error) => void warnings.push(w.message);

    process.on('warning', onWarning);

    try {
      const first = new mongoose.Schema({ a: String });
      const app = await boot([
        MongooseModule.forRoot(NOWHERE, lazy()),
        MongooseModule.forFeature([{ name: 'Thing', schema: first, collection: 'things_here' }]),
        MongooseModule.forFeature([{ name: 'Thing', schema: first }]),
        MongooseModule.forFeature([{ name: 'Thing', schema: new mongoose.Schema({ b: Number }) }]),
      ]);
      const model = app.get(getModelToken<Model<unknown>>('Thing'));

      expect(model.collection.collectionName).toBe('things_here');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(warnings.some((w) => /"Thing" is already compiled/.test(w))).toBe(true);
    } finally {
      process.off('warning', onWarning);
    }
  });

  test('connectionFactory sees the connection; transactionAsyncLocalStorage: false adds no plugin', async () => {
    const seen: string[] = [];

    @Injectable()
    class Options implements MongooseOptionsFactory {
      createMongooseOptions() {
        return {
          uri: NOWHERE,
          ...lazy({ transactionAsyncLocalStorage: false }),
          connectionFactory: (c: mongoose.Connection, name: string) => {
            seen.push(name);

            return c;
          },
        };
      }
    }
    const app = await boot([
      MongooseModule.forRootAsync({ connectionName: 'x', useClass: Options }),
    ]);
    const connection = app.get(getConnectionToken('x'));

    expect(seen).toEqual(['x']);
    expect(connection.plugins.length).toBe(0);
    const withPlugin = await boot([MongooseModule.forRoot(NOWHERE, lazy())]);

    expect(withPlugin.get(getConnectionToken()).plugins.length).toBe(1);
  });

  test('retryAttempts retries, and each failed attempt is closed; a throwing factory too', async () => {
    const before = mongoose.connections.length;
    let factories = 0;

    await expect(
      boot([
        MongooseModule.forRoot(NOWHERE, {
          serverSelectionTimeoutMS: 30,
          retryAttempts: 2,
          retryDelay: 1,
          connectionFactory: (c) => (factories++, c),
        }),
      ]),
    ).rejects.toThrow(/could not connect the "default" connection/);
    expect(factories).toBe(3);
    await expect(
      boot([
        MongooseModule.forRoot(NOWHERE, {
          ...lazy(),
          connectionFactory: () => {
            throw new Error('factory boom');
          },
        }),
      ]),
    ).rejects.toThrow(/factory boom/);
    expect(mongoose.connections.length).toBe(before);
  });

  test('a lazy connection to nowhere keeps the process up; mongooseCheck() is down', async () => {
    const app = await boot([
      MongooseModule.forRoot(NOWHERE, lazy({ retryDelay: 20 })),
      HealthModule.forRoot({ cacheTtl: 0, details: true, logger: false }),
    ]);

    await new Promise((resolve) => setTimeout(resolve, 200)); // past serverSelectionTimeoutMS
    expect(app.get(getConnectionToken()).readyState).not.toBe(1);
    const down = await app.get(HealthCheckService).check([mongooseCheck()]);

    expect(down.status).toBe('error');
    expect(JSON.stringify(down.error)).toContain('not connected');
  });
});
