/**
 * Work shared between calls runs outside any one of them: a Cache.wrap() computation, a
 * GraphQL loader batch (in the HTTP request's call), after-commit hooks. And close() waits
 * for held work on routes without request-scoped providers too.
 */
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  Bunavel,
  Controller,
  Get,
  inject,
  Injectable,
  Module,
  throwIfCallAborted,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Interceptor,
  type InterceptorNext,
  type OnApplicationShutdown,
} from 'bunavel';
import * as Drizzle from 'bunavel/drizzle';
import {
  defineLoader,
  GqlExecutionContext,
  GraphQLModule,
  Query,
  Resolver,
  type GraphQLContext,
} from 'bunavel/graphql';
import { HealthCheckService, HealthModule } from 'bunavel/health';
import { Cache, CacheModule } from 'bunavel/redis';
import { drizzle, type SQLiteBunDatabase } from 'drizzle-orm/bun-sqlite';
import { integer, sqliteTable } from 'drizzle-orm/sqlite-core';
import { gql } from './fixtures/graphql';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(imports: unknown[], controllers: Class[], providers: Class[] = []) {
  @Module({ imports: imports as Class[], controllers, providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

class Deadline implements Interceptor<Context | GqlExecutionContext> {
  intercept(_ctx: Context | GqlExecutionContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

test("a shared Cache.wrap() computation doesn't fail with its first caller's abort", async () => {
  const compute = async () => {
    await Bun.sleep(40);
    throwIfCallAborted(); // refused in an aborted call

    return { n: 42 };
  };

  @Controller('/cache')
  class Cached {
    private readonly cache = inject(Cache);
    @Get('/first')
    @UseInterceptors(Deadline)
    first() {
      return this.cache.wrap('k', 60, compute);
    }
    @Get('/second')
    second() {
      return this.cache.wrap('k', 60, compute);
    }
  }
  const { app } = await boot([CacheModule.forRoot()], [Cached]);
  const first = app.handle('/cache/first');
  const second = app.handle('/cache/second');

  expect((await first).status).toBe(503);
  const res = await second;

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ n: 42 });
});

test("a loader batch runs in the HTTP request's call, not the first resolver's", async () => {
  const users = defineLoader(async (ids: string[]) => {
    await Bun.sleep(40);
    throwIfCallAborted(); // refused in the aborted resolver's call

    return ids.map((id) => `user ${id}`);
  });

  @Resolver()
  class Fields {
    @Query(() => String, { nullable: true })
    @UseInterceptors(Deadline)
    aborted(ctx: GqlExecutionContext) {
      return (ctx.context as GraphQLContext).loader(users).load('a');
    }
    @Query(() => String, { nullable: true })
    live(ctx: GqlExecutionContext) {
      return (ctx.context as GraphQLContext).loader(users).load('b');
    }
  }
  const { app } = await boot([GraphQLModule.forRoot()], [], [Fields]);
  const { body } = await gql(app, '{ aborted live }');

  expect(body.data?.live).toBe('user b');
  expect(body.errors?.[0]?.extensions.code).toBe('SERVICE_UNAVAILABLE');
});

test('after-commit hooks run outside the call: an abort after the commit refuses none', async () => {
  const rows = sqliteTable('rows', { id: integer('id').primaryKey() });
  const log: string[] = [];

  @Controller('/tx')
  class Tx {
    @Drizzle.InjectTransactionHost()
    readonly host!: Drizzle.DrizzleTransactionHost<SQLiteBunDatabase>;
    @Get('/')
    @UseInterceptors(Deadline)
    async handler() {
      await this.host.withTransaction(async () => {
        await this.host.tx.insert(rows).values({ id: 1 });
        await this.host.afterCommit(async () => {
          await Bun.sleep(30); // the request is aborted meanwhile
          throwIfCallAborted();
          log.push('hook done');
        });
      });

      return 'ok';
    }
  }
  const client = new Database(':memory:');

  client.run('create table rows (id integer primary key)');
  const { app, errors } = await boot([Drizzle.DrizzleModule.forRoot({ drizzle, client })], [Tx]);

  expect((await app.handle('/tx')).status).toBe(503);
  await Bun.sleep(60);
  expect(log).toEqual(['hook done']);
  expect(errors).toEqual([]);
});

test('close() waits for held work on a route without request-scoped providers', async () => {
  const log: string[] = [];

  @Injectable()
  class Hooks implements OnApplicationShutdown {
    onApplicationShutdown() {
      log.push('shutdown hook');
    }
  }
  @Controller('/plain')
  @UseInterceptors(Deadline)
  class Plain {
    @Get('/')
    async handler() {
      await Bun.sleep(60);
      log.push('handler done');

      return 'late';
    }
  }
  const { app } = await boot([], [Plain], [Hooks]);

  expect((await app.handle('/plain')).status).toBe(503);
  await app.close();
  apps.length = 0;
  expect(log).toEqual(['handler done', 'shutdown hook']);
});

test("a health check shared by two requests doesn't fail with the first one's abort", async () => {
  const db = async () => {
    await Bun.sleep(40);
    throwIfCallAborted(); // refused in an aborted call

    return { db: { status: 'up' as const } };
  };

  @Controller('/health')
  class Health {
    private readonly health = inject(HealthCheckService);
    @Get('/first')
    @UseInterceptors(Deadline)
    first() {
      return this.health.check([db]);
    }
    @Get('/second')
    second() {
      return this.health.check([db]);
    }
  }
  const { app } = await boot([HealthModule.forRoot()], [Health]);
  const first = app.handle('/health/first');
  const second = app.handle('/health/second');

  expect((await first).status).toBe(503);
  expect(((await (await second).json()) as { status: string }).status).toBe('ok');
});
