// LazyModuleLoader: a failed load never tears down app singletons it only re-provides, hooks
// run imports first, nested loads fired and forgotten neither deadlock nor count as cycles,
// and a module a later failure would drop stays while a finished load hands it out.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, InjectionToken, LazyModuleLoader, Module, ModuleRef, inject } from 'bunavel';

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
    onModuleDestroy() {
      log.push(`${name}.onModuleDestroy`);
    }
  };
}

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));

  return { open, opened };
};

/** Fails the test instead of hanging when `p` never settles. */
const within = <T>(p: Promise<T>, ms = 2000): Promise<T> =>
  Promise.race([
    p,
    Bun.sleep(ms).then(() => {
      throw new Error(`still pending after ${ms}ms (deadlock?)`);
    }),
  ]);

class Probe {
  readonly ref = inject(ModuleRef);
}

describe('LazyModuleLoader: what a failed load tears down', () => {
  test('app singletons it only re-provides (alias, useValue, useFactory) are left alone', async () => {
    class Db extends logged('Db') {}
    @Module({ providers: [Db], exports: [Db], global: true })
    class DbModule {}
    const ALIAS = new InjectionToken<Db>('ALIAS');
    const VALUE = new InjectionToken<Db>('VALUE');
    const FACTORY = new InjectionToken<Db>('FACTORY');
    let bootDb: Db | undefined;

    class Breaks {
      onModuleInit() {
        throw new Error('breaks');
      }
    }
    @Module({
      providers: [
        { provide: ALIAS, useExisting: Db },
        { provide: FACTORY, inject: [Db], useFactory: (db: Db) => db },
        Breaks,
      ],
    })
    class Lazy {}
    @Module({ imports: [DbModule], providers: [Probe] })
    class Root {}

    const ctx = await Bunavel.createApplicationContext(Root, { logger: false });

    bootDb = ctx.get(Db);
    @Module({ providers: [{ provide: VALUE, useValue: bootDb }, Breaks] })
    class LazyValue {}
    const loader = ctx.get(LazyModuleLoader);

    await expect(loader.load(() => Lazy)).rejects.toThrow('breaks');
    await expect(loader.load(() => LazyValue)).rejects.toThrow('breaks');
    expect(log).toEqual(['Db built', 'Db.onModuleInit']);
    expect(ctx.get(Probe).ref.container.instantiated).toContain(bootDb);
    await ctx.close();
    expect(log.filter((l) => l === 'Db.onModuleDestroy')).toHaveLength(1);
  });
});

describe('LazyModuleLoader: hook order', () => {
  test('imports initialize before their importers, as at boot', async () => {
    class InnerService extends logged('InnerService') {}
    @Module({ providers: [InnerService], exports: [InnerService] })
    class InnerModule extends logged('InnerModule') {}
    class OuterService extends logged('OuterService') {}
    @Module({ imports: [InnerModule], providers: [OuterService] })
    class OuterModule extends logged('OuterModule') {}

    await using ctx = await Bunavel.createApplicationContext(EmptyRoot, { logger: false });
    await ctx.get(LazyModuleLoader).load(() => OuterModule);
    // As at boot: providers in module order, then module classes in module order.
    expect(log.filter((l) => l.endsWith('onModuleInit'))).toEqual([
      'InnerService.onModuleInit',
      'OuterService.onModuleInit',
      'InnerModule.onModuleInit',
      'OuterModule.onModuleInit',
    ]);
  });
});

@Module({})
class EmptyRoot {}

describe('LazyModuleLoader: loads fired and forgotten', () => {
  test("Fable's case: no deadlock through a nested load queued behind a waiting load", async () => {
    const heavyGate = gate();
    const qGate = gate();
    let heavyGotK = false;
    let qGotHeavy = false;

    class K extends logged('K') {}
    @Module({ providers: [K] })
    class KModule {}
    class HeavyStarter {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        await heavyGate.opened;
        // K is queued at the top level, behind Q.
        await this.loader.load(() => KModule);
        heavyGotK = true;
      }
    }
    @Module({ providers: [HeavyStarter] })
    class HeavyModule {}
    class PStarter {
      private readonly loader = inject(LazyModuleLoader);
      onModuleInit() {
        void this.loader.load(() => HeavyModule); // fired and forgotten
      }
    }
    @Module({ providers: [PStarter] })
    class PModule {}
    class QStarter {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        await qGate.opened;
        await this.loader.load(() => HeavyModule);
        qGotHeavy = true;
      }
    }
    @Module({ providers: [QStarter] })
    class QModule {}

    await using ctx = await Bunavel.createApplicationContext(EmptyRoot, { logger: false });
    const loader = ctx.get(LazyModuleLoader);

    await loader.load(() => PModule); // Heavy now runs in P's queue
    const q = loader.load(() => QModule);
    const k = loader.load(() => KModule); // queued behind Q

    await Bun.sleep(5);
    heavyGate.open(); // Heavy waits for K
    await Bun.sleep(5);
    qGate.open(); // Q waits for Heavy, which waits for K, which waited for Q
    await within(Promise.all([q, k]));
    expect(heavyGotK && qGotHeavy).toBe(true);
  });

  test('a load fired and forgotten is no cycle: its hook may await the load that fired it', async () => {
    const release = gate();

    class LoadsA {
      got: ModuleRef | undefined;
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        this.got = await this.loader.load(() => AModule);
      }
    }
    @Module({ providers: [LoadsA] })
    class BModule {}
    class FiresB {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        this.loader.load(() => BModule).catch(() => {}); // not awaited
        await release.opened;
      }
    }
    @Module({ providers: [FiresB] })
    class AModule {}

    await using ctx = await Bunavel.createApplicationContext(EmptyRoot, { logger: false });
    const loader = ctx.get(LazyModuleLoader);
    const a = loader.load(() => AModule);

    await Bun.sleep(10);
    release.open();
    const ref = await within(a);
    // B's hook gets A once A is done: no "circular" error, no hang.
    const b = await within(loader.load(() => BModule));

    expect(b.get(LoadsA)!.got).toBe(ref);
  });
});

describe('LazyModuleLoader: what a finished load hands out', () => {
  test('a module a finished nested load returned stays when the load around it fails', async () => {
    class Shared extends logged('Shared') {
      ok() {
        return 'ok';
      }
    }
    @Module({ providers: [Shared], exports: [Shared] })
    class SharedModule {}
    let nested: ModuleRef | undefined;

    class LoadsShared {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        nested = await this.loader.load(() => SharedModule);
      }
    }
    class BreaksLater {
      onModuleInit() {
        throw new Error('parent breaks');
      }
    }
    @Module({ imports: [SharedModule], providers: [LoadsShared, BreaksLater] })
    class Parent {}
    @Module({ providers: [Probe] })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const loader = ctx.get(LazyModuleLoader);

    await expect(loader.load(() => Parent)).rejects.toThrow('parent breaks');
    const again = await loader.load(() => SharedModule);

    expect(again).toBe(nested!);
    expect(ctx.get(Probe).ref.container.modules).toContain(again);
    expect(again.get(Shared)!.ok()).toBe('ok');
    expect(log).not.toContain('Shared.onModuleDestroy');
  });
});
