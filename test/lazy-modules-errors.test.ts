// LazyModuleLoader: errors (controllers, failing hooks, bad loaders, shutdown), the cache
// of dynamic modules, waiting for loads in flight at close, and overrides of the built-ins.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  DiscoveryService,
  Get,
  InjectionToken,
  LazyModuleLoader,
  Module,
  ModuleRef,
  inject,
  type DynamicModule,
} from 'bunavel';
import { Test } from 'bunavel/testing';
import { SharedModule } from './fixtures/lazy/shared';

const log: string[] = [];

afterEach(() => {
  log.length = 0;
});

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
    onFrameworkShutdown() {
      log.push(`${name}.onFrameworkShutdown`);
    }
  };
}

@Module({ imports: [SharedModule] })
class AppModule {}

const boot = () => Bunavel.createApplicationContext(AppModule, { logger: false });

/** A factory provider that waits for `gate`. */
function gated(token: InjectionToken<string>, gate: Promise<void>) {
  return {
    provide: token,
    useFactory: async () => {
      await gate;

      return 'ready';
    },
  };
}

describe('LazyModuleLoader: errors', () => {
  test('controllers are refused with a clear error, and nothing is left behind', async () => {
    const Service = logged('Service');

    @Controller('/reports')
    class ReportsController {
      @Get('/')
      list() {
        return [];
      }
    }
    @Module({ providers: [Service], controllers: [ReportsController] })
    class WithRoutes {}
    @Module({ imports: [WithRoutes] })
    class Outer {}
    class Probe {
      readonly ref = inject(ModuleRef);
    }
    @Module({ imports: [SharedModule], providers: [Probe] })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const loader = ctx.get(LazyModuleLoader);
    const modules = () => ctx.get(Probe).ref.container.modules.length;
    const before = modules();

    await expect(loader.load(() => Outer)).rejects.toThrow(
      'LazyModuleLoader.load(Outer): WithRoutes (ReportsController) declares controllers. ' +
        'A lazily loaded module can only add providers',
    );
    expect(log).toEqual([]);
    expect(modules()).toBe(before);
    // Still refused: the failure wasn't cached as a success.
    await expect(loader.load(() => Outer)).rejects.toThrow(/declares controllers/);
  });

  test('a failing onModuleInit shuts down what initialized, drops the module, and a retry works', async () => {
    let fail = true;
    const First = logged('First');

    class Second extends logged('Second') {
      readonly first = inject(First);
      override onModuleInit() {
        if (fail) throw new Error('not yet');

        super.onModuleInit();
      }
    }
    @Module({ providers: [First, Second] })
    class Flaky {}

    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const loader = ctx.get(LazyModuleLoader);

    await expect(loader.load(() => Flaky)).rejects.toThrow('not yet');
    // First initialized, so it is shut down; Second never did, so it isn't.
    expect(log).toEqual([
      'First built',
      'Second built',
      'First.onModuleInit',
      'First.onModuleDestroy',
      'First.onApplicationShutdown',
      'First.onFrameworkShutdown',
    ]);
    log.length = 0;
    fail = false;
    const ref = await loader.load(() => Flaky);

    expect(log).toEqual([
      'First built',
      'Second built',
      'First.onModuleInit',
      'Second.onModuleInit',
      'First.onApplicationBootstrap',
      'Second.onApplicationBootstrap',
    ]);
    expect(ref.get(Second)!.first).toBe(ref.get(First)!);
    log.length = 0;
    await ctx.close();
    // The dropped instances aren't shut down a second time.
    expect(log.filter((l) => l.endsWith('onModuleDestroy'))).toEqual([
      'Second.onModuleDestroy',
      'First.onModuleDestroy',
    ]);
  });

  test('a load started from a lazy module hook runs inside it (no deadlock)', async () => {
    const Inner = logged('Inner');

    @Module({ providers: [Inner] })
    class InnerModule {}
    class Starter {
      private readonly loader = inject(LazyModuleLoader);
      inner: ModuleRef | undefined;
      async onModuleInit() {
        this.inner = await this.loader.load(() => InnerModule);
      }
    }
    @Module({ providers: [Starter] })
    class OuterModule {}

    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const loader = ctx.get(LazyModuleLoader);
    const outer = await loader.load(() => OuterModule);

    expect(outer.get(Starter)!.inner).toBe(await loader.load(() => InnerModule));
    expect(log).toEqual(['Inner built', 'Inner.onModuleInit', 'Inner.onApplicationBootstrap']);
  });

  test('a module another load is still building is handed out once it is built', async () => {
    const SLOW = new InjectionToken<string>('SLOW');

    @Module({
      providers: [
        {
          provide: SLOW,
          useFactory: async () => {
            await Bun.sleep(20);

            return 'ready';
          },
        },
      ],
      exports: [SLOW],
    })
    class Slow {}
    @Module({ imports: [Slow] })
    class UsesSlow {}

    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const loader = ctx.get(LazyModuleLoader);
    const outer = loader.load(() => UsesSlow);

    // Asked for while UsesSlow's load is scanning and building it.
    await Bun.sleep(1);
    const slow = await loader.load(() => Slow);

    expect(slow.get(SLOW)).toBe('ready');
    await outer;
  });

  test('a bad loader fails with a clear TypeError', async () => {
    class NotAModule {}
    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const loader = ctx.get(LazyModuleLoader);

    await expect(loader.load(() => import('./fixtures/lazy/shared') as never)).rejects.toThrow(
      /an object that is not a module \(the import itself\?/,
    );
    await expect(loader.load(() => NotAModule)).rejects.toThrow(
      'LazyModuleLoader.load(): expected a module, got NotAModule, which has no @Module()',
    );
  });

  test('a dynamic module is cached by its object', async () => {
    let built = 0;

    class Conf {
      constructor() {
        built++;
      }
    }
    @Module({})
    class ConfModule {
      static forRoot(): DynamicModule {
        return { module: ConfModule, providers: [Conf], exports: [Conf] };
      }
    }
    const once = ConfModule.forRoot();

    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const loader = ctx.get(LazyModuleLoader);

    expect(await loader.load(() => once)).toBe(await loader.load(() => once));
    expect(built).toBe(1);
    await loader.load(() => ConfModule.forRoot());
    expect(built).toBe(2);
  });

  test('loads are refused once the app is shutting down', async () => {
    @Module({})
    class Late {}
    const ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    const loader = ctx.get(LazyModuleLoader);

    await ctx.close();
    await expect(loader.load(() => Late)).rejects.toThrow(
      'LazyModuleLoader.load(Late): the application is shutting down',
    );
  });
});

describe('LazyModuleLoader: shutdown and overrides', () => {
  test('close() waits for a load in flight, then tears it down; queued ones are refused', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const SLOW = new InjectionToken<string>('SLOW');
    const Service = logged('Service');

    @Module({ providers: [Service, gated(SLOW, gate)] })
    class Slow {}
    const Queued = logged('Queued');

    @Module({ providers: [Queued] })
    class QueuedModule {}

    const ctx = await boot();
    const loader = ctx.get(LazyModuleLoader);
    const slow = loader.load(() => Slow);
    const queued = loader.load(() => QueuedModule);

    await Bun.sleep(5);
    const closing = ctx.close();

    await expect(queued).rejects.toThrow(
      'LazyModuleLoader.load(QueuedModule): the application is shutting down',
    );
    setTimeout(open, 10);
    await closing;
    expect((await slow).get(SLOW)).toBe('ready');
    expect(log).toEqual([
      'Service built',
      'Service.onModuleInit',
      'Service.onApplicationBootstrap',
      'Service.onModuleDestroy',
      'Service.onApplicationShutdown',
      'Service.onFrameworkShutdown',
    ]);
  });

  test('overrideProvider() replaces the built-ins', async () => {
    const fakeLoader = { load: async () => 'fake' };

    class FakeDiscovery {
      getProviders() {
        return [];
      }
    }
    class User {
      readonly loader = inject(LazyModuleLoader);
      readonly discovery = inject(DiscoveryService);
    }
    @Module({ providers: [User] })
    class Root {}
    const app = await Test.createTestingModule(Root)
      .overrideProvider(LazyModuleLoader)
      .useValue(fakeLoader as never)
      .overrideProvider(DiscoveryService)
      .useClass(FakeDiscovery as never)
      .compile();

    expect(app.get(User).loader).toBe(fakeLoader as never);
    expect(app.get(User).discovery).toBeInstanceOf(FakeDiscovery);
    expect(app.get(LazyModuleLoader)).toBe(fakeLoader as never);
    await app.close();
  });
});
