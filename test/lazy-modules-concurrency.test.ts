// LazyModuleLoader under concurrency: what a load owns, nested and queued loads, cycles,
// shutdown while loading, and testing overrides of the built-ins.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Injectable,
  InjectionToken,
  LazyModuleLoader,
  Module,
  ModuleRef,
  Scope,
  inject,
} from 'bunavel';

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
    onFrameworkShutdown() {
      log.push(`${name}.onFrameworkShutdown`);
    }
  };
}

class Probe {
  readonly ref = inject(ModuleRef);
}
@Module({ providers: [Probe] })
class AppModule {}

const boot = () => Bunavel.createApplicationContext(AppModule, { logger: false });

/** A factory provider that waits for `gate` (then throws if `fail` says so). */
function gated(token: InjectionToken<string>, gate: Promise<void>, fail?: () => boolean) {
  return {
    provide: token,
    useFactory: async () => {
      await gate;

      if (fail?.()) throw new Error(`${token.toString()} failed`);

      return 'ready';
    },
  };
}

describe('LazyModuleLoader: what a load owns', () => {
  test('a failed load leaves alone instances built elsewhere meanwhile; it owns its transients', async () => {
    const Unrelated = logged('Unrelated');

    @Injectable({ scope: Scope.TRANSIENT })
    class Helper extends logged('Helper') {}
    @Injectable({ scope: Scope.TRANSIENT })
    class OutsideTransient extends logged('OutsideTransient') {}
    class Service extends logged('Service') {
      readonly helper = inject(Helper);
    }
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const SLOW = new InjectionToken<string>('SLOW');

    @Module({ providers: [Service, Helper, gated(SLOW, gate, () => true)] })
    class Failing {}
    @Module({ providers: [Probe, OutsideTransient] })
    class Root {}

    await using ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const container = ctx.get(Probe).ref.container;
    const loading = ctx.get(LazyModuleLoader).load(() => Failing);

    await Bun.sleep(5);
    // Meanwhile: the app tracks an instance of its own (a server it starts), and other code
    // fetches a transient (the caller's: no hooks).
    const unrelated = new Unrelated();

    container.track(unrelated);
    ctx.get(OutsideTransient);
    open();
    await expect(loading).rejects.toThrow('failed');
    expect(container.instantiated).toContain(unrelated);
    expect(
      log.filter((l) => l.startsWith('Unrelated.') || l.startsWith('OutsideTransient.')),
    ).toEqual([]);
  });

  test('a successful load initializes only what it built, transients it injects included', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class Helper extends logged('Helper') {}
    class Service extends logged('Service') {
      readonly helper = inject(Helper);
    }
    @Module({ providers: [Service, Helper] })
    class Lazy {}
    const Stray = logged('Stray');

    const ctx = await boot();
    const container = ctx.get(Probe).ref.container;

    container.track(new Stray());
    await ctx.get(LazyModuleLoader).load(() => Lazy);
    expect(log.filter((l) => l.endsWith('onModuleInit'))).toEqual([
      'Helper.onModuleInit',
      'Service.onModuleInit',
    ]);
    log.length = 0;
    await ctx.close();
    expect(log.filter((l) => l.endsWith('onModuleDestroy'))).toEqual([
      'Service.onModuleDestroy',
      'Helper.onModuleDestroy',
      'Stray.onModuleDestroy',
    ]);
  });

  test('a failed load runs the framework shutdown phase on what it built', async () => {
    let fail = true;

    class Service extends logged('Service') {
      override onModuleInit() {
        super.onModuleInit();
      }
    }
    class Breaks {
      onModuleInit() {
        if (fail) throw new Error('breaks');
      }
    }
    @Module({ providers: [Service, Breaks] })
    class Lazy {}
    await using ctx = await boot();
    await expect(ctx.get(LazyModuleLoader).load(() => Lazy)).rejects.toThrow('breaks');
    expect(log).toEqual([
      'Service built',
      'Service.onModuleInit',
      'Service.onModuleDestroy',
      'Service.onFrameworkShutdown',
    ]);
    fail = false;
  });
});

describe('LazyModuleLoader: nested and queued loads', () => {
  test('a hook that loads a module queued behind its own load runs it now (no deadlock)', async () => {
    const B = logged('B');

    @Module({ providers: [B] })
    class BModule {}
    class AStarter {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        await this.loader.load(() => BModule);
      }
    }
    @Module({ providers: [AStarter] })
    class AModule {}

    await using ctx = await boot();
    const loader = ctx.get(LazyModuleLoader);
    const [a, b] = await Promise.all([loader.load(() => AModule), loader.load(() => BModule)]);

    expect(a.get(AStarter)).toBeInstanceOf(AStarter);
    expect(b.get(B)).toBeInstanceOf(B);
    expect(log.filter((l) => l === 'B built')).toHaveLength(1);
  });

  test('sibling loads run one at a time; a failed one keeps the module the other uses', async () => {
    const Shared = logged('Shared');

    @Module({ providers: [Shared], exports: [Shared] })
    class SharedModule {}
    let shared: unknown;

    class BreaksB {
      readonly shared = inject(Shared);
      onModuleInit() {
        throw new Error('B breaks');
      }
    }
    class UsesC {
      readonly shared = inject(Shared);
      onModuleInit() {
        shared = this.shared;
      }
    }
    @Module({ imports: [SharedModule], providers: [BreaksB] })
    class BModule {}
    @Module({ imports: [SharedModule], providers: [UsesC] })
    class CModule {}
    let results: PromiseSettledResult<ModuleRef>[] = [];

    class Starter {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        results = await Promise.allSettled([
          this.loader.load(() => BModule),
          this.loader.load(() => CModule),
        ]);
      }
    }
    @Module({ providers: [Starter] })
    class AModule {}

    await using ctx = await boot();
    const loader = ctx.get(LazyModuleLoader);

    await loader.load(() => AModule);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
    // B ran first and failed: its Shared was dropped; C built its own and keeps it.
    const c = (results[1] as PromiseFulfilledResult<ModuleRef>).value;

    expect(c.get(UsesC)!.shared as unknown).toBe(shared);
    expect(log.filter((l) => l.startsWith('Shared'))).toEqual([
      'Shared built',
      'Shared.onModuleInit',
      'Shared.onModuleDestroy',
      'Shared.onFrameworkShutdown',
      'Shared built',
      'Shared.onModuleInit',
    ]);
  });

  test('a load from a timer a finished load left behind waits its turn at the top level', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const SLOW = new InjectionToken<string>('SLOW');

    @Module({ providers: [gated(SLOW, gate)] })
    class SlowModule {}
    const Late = logged('Late');

    @Module({ providers: [Late] })
    class LateModule {}
    let later: Promise<ModuleRef> | undefined;
    let fire!: () => void;
    const fired = new Promise<void>((r) => (fire = r));

    class Timer {
      private readonly loader = inject(LazyModuleLoader);
      onModuleInit() {
        // Runs after this load has finished, in the async context its hook left behind.
        setTimeout(() => {
          later = this.loader.load(() => LateModule);
          fire();
        }, 20);
      }
    }
    @Module({ providers: [Timer] })
    class TimerModule {}

    await using ctx = await boot();
    const loader = ctx.get(LazyModuleLoader);

    await loader.load(() => TimerModule);
    const slow = loader.load(() => SlowModule);

    await fired;
    await Bun.sleep(10);
    // Queued behind the slow load, not run beside it.
    expect(log).toEqual([]);
    open();
    await slow;
    await later;
    expect(log).toEqual(['Late built', 'Late.onModuleInit']);
  });

  test('a circular lazy load fails with the cycle named', async () => {
    let error: unknown;

    class LoadsA {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        await this.loader.load(() => AModule).catch((e: unknown) => (error = e));
      }
    }
    @Module({ providers: [LoadsA] })
    class BModule {}
    class LoadsB {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        await this.loader.load(() => BModule);
      }
    }
    @Module({ providers: [LoadsB] })
    class AModule {}

    await using ctx = await boot();
    await ctx.get(LazyModuleLoader).load(() => AModule);
    expect(String(error)).toContain(
      'LazyModuleLoader.load(AModule): circular lazy load BModule → AModule → BModule',
    );
  });
});
