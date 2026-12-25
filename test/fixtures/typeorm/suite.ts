import { afterEach, describe, expect, test } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { HealthCheckService, HealthModule, typeormCheck } from 'bunavel/health';
import {
  InjectDataSource,
  InjectEntityManager,
  InjectRepository,
  InjectTransactionHost,
  Transactional,
  TransactionFinishedError,
  TypeOrmModule,
  TypeOrmTransactionHost,
  getDataSourceToken,
  getRepositoryToken,
  type TypeOrmModuleOptions,
} from 'bunavel/typeorm';
import { DataSource, EntityManager, type Repository } from 'typeorm';
import { Post, TagSchema, User, type Tag } from './entities';

const quiet = { debug() {}, warn() {}, error() {}, log() {} };

export class Users {
  @InjectRepository(User) readonly users!: Repository<User>;
  @InjectRepository(Post) readonly posts!: Repository<Post>;
  @InjectRepository(TagSchema) readonly tags!: Repository<Tag>;
  @InjectDataSource() readonly ds!: DataSource;
  @InjectEntityManager() readonly manager!: EntityManager;
  @InjectTransactionHost() readonly host!: TypeOrmTransactionHost;

  @Transactional()
  async signUp(name: string, fail = false) {
    const user = await this.users.save(this.users.create({ name })); // injected: joins

    await this.host.tx.save(Post, { title: `hello from ${name}`, authorId: user.id });

    if (fail) throw new Error('declined');

    return user;
  }

  @Transactional({ propagation: 'requiresNew' })
  async audit(name: string) {
    await this.users.save({ name: `audit ${name}` });
  }

  @Transactional()
  async signUpWithAudit(name: string) {
    await this.users.save({ name });
    await this.audit(name);
    throw new Error('rolled back');
  }

  async names() {
    return (await this.users.find({ order: { name: 'ASC' } })).map((u) => u.name);
  }
}

/**
 * The TypeORM suite, run on one database: `options` builds a fresh data source's options
 * (`synchronize: true`), `clean` empties the tables between tests.
 */
export function typeormSuite(
  label: string,
  options: () => TypeOrmModuleOptions,
  clean: (ds: DataSource) => Promise<void>,
  extra: { singleConnection: boolean },
) {
  const apps: Application[] = [];

  async function boot(imports: unknown[], providers: Class[] = []): Promise<Application> {
    @Module({ imports: imports as Class[], providers })
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    await app.init();

    return app;
  }

  const feature = TypeOrmModule.forFeature([User, Post, TagSchema]);
  const root = () => TypeOrmModule.forRoot({ ...options(), autoLoadEntities: true });

  describe(label, () => {
    afterEach(async () => {
      while (apps.length) {
        const app = apps.pop()!;
        const ds = app.get(DataSource);

        if (ds.isInitialized) await clean(ds);

        await app.close();
      }
    });

    test('forFeature repositories, autoLoadEntities, data source and manager tokens', async () => {
      const app = await boot([root(), feature], [Users]);
      const svc = app.get(Users);

      expect(svc.ds).toBe(app.get(DataSource));
      expect(svc.ds).toBe(app.get(getDataSourceToken()));
      expect(svc.manager).toBe(svc.ds.manager);
      expect(app.get(EntityManager)).toBe(svc.ds.manager);
      expect(svc.ds.entityMetadatas.map((m) => m.tableName).sort()).toEqual([
        'to_posts',
        'to_tags',
        'to_users',
      ]);
      const ada = await svc.users.save(svc.users.create({ name: 'ada' }));

      await svc.posts.save({ title: 'notes', authorId: ada.id });
      await svc.tags.save({ label: 'math' });
      const found = await svc.users.findOneOrFail({
        where: { id: ada.id },
        relations: { posts: true },
      });

      expect(found.posts.map((p) => p.title)).toEqual(['notes']);
      expect(found.source).toBe('hook'); // @BeforeInsert, through the adapted decorator
      expect(found.createdAt).toBeInstanceOf(Date); // inherited from the base class
      expect(await svc.tags.findOneBy({ label: 'math' })).toEqual({
        id: expect.any(Number),
        label: 'math',
      });
      expect(app.get(getRepositoryToken(User))).toBe(svc.users);
    });

    test('@Transactional: injected repositories and host.tx commit and roll back together', async () => {
      const app = await boot([root(), feature], [Users]);
      const svc = app.get(Users);

      await svc.signUp('ada');
      await expect(svc.signUp('bob', true)).rejects.toThrow('declined');
      expect(await svc.names()).toEqual(['ada']);
      expect((await svc.posts.find()).map((p) => p.title)).toEqual(['hello from ada']);
    });

    test('nested savepoints roll back alone', async () => {
      const app = await boot([root(), feature], [Users]);
      const { host, users } = app.get(Users);

      await host.withTransaction(async () => {
        await users.save({ name: 'a' });
        await host
          .withTransaction({ propagation: 'nested' }, async () => {
            await users.save({ name: 'b' });
            throw new Error('inner');
          })
          .catch(() => {});
        await host.withTransaction({ propagation: 'nested' }, () => users.save({ name: 'c' }));
      });
      expect(await app.get(Users).names()).toEqual(['a', 'c']);
    });

    test('concurrent transactions each see their own', async () => {
      const app = await boot([root(), feature], [Users]);
      const svc = app.get(Users);
      const results = await Promise.allSettled([
        svc.signUp('a'),
        svc.signUp('b', true),
        svc.signUp('c'),
      ]);

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
      expect(await svc.names()).toEqual(['a', 'c']);
    });

    test(
      extra.singleConnection
        ? 'requiresNew inside a transaction is refused (one connection)'
        : 'requiresNew commits on its own',
      async () => {
        const app = await boot([root(), feature], [Users]);
        const svc = app.get(Users);

        if (extra.singleConnection) {
          await expect(svc.signUpWithAudit('x')).rejects.toThrow(
            /requiresNew inside a transaction/,
          );
          expect(await svc.names()).toEqual([]);
        } else {
          await expect(svc.signUpWithAudit('x')).rejects.toThrow('rolled back');
          expect(await svc.names()).toEqual(['audit x']);
        }
      },
    );

    test('afterCommit runs after the outer commit; ended transactions are not joined', async () => {
      const app = await boot([root(), feature], [Users]);
      const { host, users } = app.get(Users);
      const fired: string[] = [];
      let late!: () => Promise<unknown[]>;

      await host.withTransaction(async () => {
        await users.save({ name: 'a' });
        await host
          .withTransaction({ propagation: 'nested' }, async () => {
            await host.afterCommit(() => void fired.push('dropped'));
            throw new Error('inner');
          })
          .catch(() => {});
        await host.afterCommit(() => void fired.push('outer'));
        expect(fired).toEqual([]);
        // The transaction's context, to run in once it has ended: a timer could fire before COMMIT does.
        const inTransaction = AsyncLocalStorage.snapshot();

        late = () =>
          inTransaction(async () => [
            host.isTransactionActive(),
            await host.afterCommit(() => {}).catch((e: unknown) => e),
          ]);
      });
      expect(fired).toEqual(['outer']);
      const [active, error] = await late();

      expect(active).toBe(false);
      expect(error).toBeInstanceOf(TransactionFinishedError);
      expect(host.tx).toBe(host.dataSource.manager);
    });

    test('typeormCheck() is up, and the data source is destroyed on close', async () => {
      const app = await boot([
        root(),
        HealthModule.forRoot({ cacheTtl: 0, details: true, logger: quiet }),
      ]);
      const health = app.get(HealthCheckService);

      expect((await health.check([typeormCheck()])).status).toBe('ok');
      const ds = app.get(DataSource);

      // autoLoadEntities finds this app's forFeature() entities only: it imports none.
      expect(ds.entityMetadatas).toEqual([]);
      apps.pop();
      await app.close();
      expect(ds.isInitialized).toBe(false);
    });
  });
}
