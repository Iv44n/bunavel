// LazyModuleLoader: modules loaded after boot, their hooks, the cache, shared modules,
// teardown with the app, and the errors (controllers, failing hooks, bad loaders).
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  LazyModuleLoader,
  Module,
  ModuleRef,
  InjectionToken,
  inject,
} from 'bunavel';
import { Test, request } from 'bunavel/testing';
import { SharedClock, SharedModule } from './fixtures/lazy/shared';

const log: string[] = [];

afterEach(() => {
  log.length = 0;
});

/** A class that logs its construction and hooks under `name`. */
function logged(name: string) {
  return class {
    constructor() {
      log.push(`${name} built`);
    }
    onModuleInit() {
      log.push(`${name}.onModuleInit`);
    }
    onApplicationBootstrap() {
      log.push(`${name}.onApplicationBootstrap`);
    }
    onModuleDestroy() {
      log.push(`${name}.onModuleDestroy`);
    }
    onApplicationShutdown() {
      log.push(`${name}.onApplicationShutdown`);
    }
  };
}

@Module({ imports: [SharedModule] })
class AppModule {}

describe('LazyModuleLoader', () => {
  test('loads a module from a dynamic import: built, hooks run, shared modules reused', async () => {
    const ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const builtAtBoot = SharedClock.built;
    const loader = ctx.get(LazyModuleLoader);
    const reports = await loader.load(() =>
      import('./fixtures/lazy/reports.module').then((m) => m.ReportsModule),
    );
    const { ReportsService, reportsLog } = await import('./fixtures/lazy/reports.module');

    expect(reports).toBeInstanceOf(ModuleRef);
    expect(reports.get(ReportsService)!.build()).toBe('report at 42');
    expect(reportsLog).toEqual([
      'file read',
      'ReportsService built',
      'ReportsService.onModuleInit',
      'ReportsService.onApplicationBootstrap',
    ]);
    // The global module the app loaded at boot is shared, not built again.
    expect(SharedClock.built).toBe(builtAtBoot);
    await ctx.close();
    expect(reportsLog.at(-1)).toBe('ReportsService.onModuleDestroy');
  });

  test('nothing is built before load(); a second load returns the same ModuleRef', async () => {
    const Service = logged('Service');

    @Module({ providers: [Service] })
    class Lazy {}
    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    expect(log).toEqual([]);
    const loader = ctx.get(LazyModuleLoader);
    const [a, b] = await Promise.all([loader.load(() => Lazy), loader.load(async () => Lazy)]);
    const c = await loader.load(Lazy);

    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(a.get(Service)).toBe(c.get(Service));
    expect(log).toEqual([
      'Service built',
      'Service.onModuleInit',
      'Service.onApplicationBootstrap',
    ]);
  });

  test('a module imported at boot comes back as it is', async () => {
    @Module({ imports: [SharedModule] })
    class Root {}
    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const ref = await ctx.get(LazyModuleLoader).load(() => SharedModule);

    expect(ref.get(SharedClock)).toBe(ctx.get(SharedClock));
  });

  test('its imports are built once, dependencies first; modules already loaded are shared', async () => {
    const Db = logged('Db');
    const Users = logged('Users');
    const Billing = logged('Billing');

    @Module({ providers: [Db], exports: [Db] })
    class DbModule {}
    class UsersService extends Users {
      readonly db = inject(Db);
    }
    class BillingService extends Billing {
      readonly db = inject(Db);
    }
    @Module({ imports: [DbModule], providers: [UsersService], exports: [UsersService] })
    class UsersModule {}
    @Module({ imports: [DbModule], providers: [BillingService] })
    class BillingModule {}

    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const loader = ctx.get(LazyModuleLoader);
    const users = await loader.load(() => UsersModule);

    // Built in module order, as at boot: the import's providers first.
    expect(log).toEqual([
      'Db built',
      'Users built',
      'Db.onModuleInit',
      'Users.onModuleInit',
      'Db.onApplicationBootstrap',
      'Users.onApplicationBootstrap',
    ]);
    log.length = 0;
    const billing = await loader.load(() => BillingModule);

    // DbModule came with UsersModule: shared, not built again.
    expect(log).toEqual([
      'Billing built',
      'Billing.onModuleInit',
      'Billing.onApplicationBootstrap',
    ]);
    expect(billing.get(BillingService)!.db).toBe(users.get(UsersService)!.db);
  });

  test('async factories are awaited, and the module class gets hooks too', async () => {
    const CONFIG = new InjectionToken<{ ready: boolean }>('CONFIG');

    class LazyModuleClass {
      onModuleInit() {
        log.push('module.onModuleInit');
      }
    }
    @Module({
      providers: [
        {
          provide: CONFIG,
          useFactory: async () => {
            await Bun.sleep(1);

            return { ready: true };
          },
        },
      ],
    })
    class Lazy extends LazyModuleClass {}
    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const ref = await ctx.get(LazyModuleLoader).load(() => Lazy);

    expect(ref.get(CONFIG)).toEqual({ ready: true });
    expect(log).toEqual(['module.onModuleInit']);
  });

  test('its instances shut down with the app, before what they depend on', async () => {
    const Boot = logged('Boot');

    @Module({ providers: [Boot], exports: [Boot], global: true })
    class BootModule {}
    class LazyService extends logged('Lazy') {
      readonly boot = inject(Boot);
    }
    @Module({ providers: [LazyService] })
    class Lazy {}
    @Module({ imports: [BootModule] })
    class Root {}

    const ctx = await Bunavel.createApplicationContext(Root, { logger: false });

    await ctx.get(LazyModuleLoader).load(() => Lazy);
    log.length = 0;
    await ctx.close();
    expect(log).toEqual([
      'Lazy.onModuleDestroy',
      'Boot.onModuleDestroy',
      'Lazy.onApplicationShutdown',
      'Boot.onApplicationShutdown',
    ]);
  });

  test('in an HTTP app: a route loads a module on its first request', async () => {
    let loads = 0;

    class Heavy {
      constructor() {
        loads++;
      }
      run() {
        return 'heavy';
      }
    }
    @Module({ providers: [Heavy] })
    class HeavyModule {}
    @Controller('/heavy')
    class HeavyController {
      private readonly loader = inject(LazyModuleLoader);
      @Get('/')
      async run() {
        const ref = await this.loader.load(() => Promise.resolve(HeavyModule));

        return { result: ref.get(Heavy)!.run() };
      }
    }
    @Module({ controllers: [HeavyController] })
    class Root {}

    const app = await Test.createTestingModule(Root).compile();

    await request(app).get('/heavy').expect(200, { result: 'heavy' });
    await request(app).get('/heavy').expect(200, { result: 'heavy' });
    expect(loads).toBe(1);
    await app.close();
  });
});
