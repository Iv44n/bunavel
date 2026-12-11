// LazyModuleLoader edge cases: a wait the loader can't see is reported, a module kept after
// its creator failed finishes its lifecycle, and instances a lazy hook builds in an app
// module stay the app's, while transients from an app module that its providers inject are
// the load's.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Injectable, LazyModuleLoader, Module, ModuleRef, Scope, inject } from 'bunavel';

const log: string[] = [];

afterEach(() => {
  log.length = 0;
});

function logged(name: string) {
  return class {
    onModuleInit() {
      log.push(`${name}.onModuleInit`);
    }
    onApplicationBootstrap() {
      log.push(`${name}.onApplicationBootstrap`);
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

async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(5);
  }
}

/** The app module's own ModuleRef, exported to every module. */
class BootRef {
  readonly ref = inject(ModuleRef);
}
@Module({ providers: [BootRef], exports: [BootRef], global: true })
class AppModule {}

describe('LazyModuleLoader: residual cases', () => {
  test('a load stuck behind a hook waiting through a promise of its own is reported once', async () => {
    const warnings: string[] = [];
    const logger = {
      debug() {},
      log() {},
      warn: (message: string) => void warnings.push(message),
      error() {},
    };
    const started = gate();
    const release = gate();
    const holder: { ready?: Promise<unknown> } = {};

    @Module({})
    class BModule {}
    class Waits {
      async onModuleInit() {
        await started.opened;
        // A plain promise the loader can't see through: it deadlocks until released.
        await Promise.race([holder.ready, release.opened]);
      }
    }
    @Module({ providers: [Waits] })
    class AModule {}

    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger });
    const loader = ctx.get(LazyModuleLoader);

    (loader as unknown as { stallWarnMs: number }).stallWarnMs = 30;
    const a = loader.load(() => AModule);

    await Bun.sleep(5);
    holder.ready = (async () => loader.load(() => BModule))(); // queued behind A
    started.open();
    await until(() => warnings.length > 0);
    expect(warnings[0]).toContain(
      'LazyModuleLoader: load(BModule) has waited 30ms behind load(AModule), which is still running',
    );
    expect(warnings[0]).toContain('keep and await the promise load() returns instead');
    release.open();
    await a;
    await holder.ready;
    expect(warnings).toHaveLength(1);
  });

  test('a module kept after the load that built it failed still gets onApplicationBootstrap', async () => {
    class Shared extends logged('Shared') {}
    @Module({ providers: [Shared], exports: [Shared] })
    class SharedModule {}
    class LoadsShared {
      private readonly loader = inject(LazyModuleLoader);
      async onModuleInit() {
        await this.loader.load(() => SharedModule);
      }
    }
    class BreaksLater {
      onModuleInit() {
        throw new Error('parent breaks');
      }
    }
    @Module({ imports: [SharedModule], providers: [LoadsShared, BreaksLater] })
    class Parent {}

    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });
    await expect(ctx.get(LazyModuleLoader).load(() => Parent)).rejects.toThrow('parent breaks');
    expect(log).toEqual(['Shared.onModuleInit', 'Shared.onApplicationBootstrap']);
  });

  test('an instance a lazy hook builds in an app module stays the app’s when the load fails', async () => {
    class Helper extends logged('Helper') {}
    let built: Helper | undefined;

    class UsesBoot {
      private readonly boot = inject(BootRef);
      onModuleInit() {
        built = this.boot.ref.instantiate(Helper);
      }
    }
    class Breaks {
      onModuleInit() {
        throw new Error('breaks');
      }
    }
    @Module({ providers: [UsesBoot, Breaks] })
    class Lazy {}

    const ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });

    await expect(ctx.get(LazyModuleLoader).load(() => Lazy)).rejects.toThrow('breaks');
    const bootRef = ctx.get(BootRef).ref;

    // Not torn down, still tracked, and still the module's cached instance.
    expect(log).not.toContain('Helper.onModuleDestroy');
    expect(bootRef.container.instantiated).toContain(built);
    expect(bootRef.instantiate(Helper)).toBe(built!);
    await ctx.close();
    expect(log.filter((l) => l === 'Helper.onModuleDestroy')).toHaveLength(1);
  });

  test("a transient an app module exports, injected by a lazy provider, is the load's", async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class Clock extends logged('Clock') {}
    @Module({ providers: [Clock], exports: [Clock], global: true })
    class ClockModule {}
    class UsesClock {
      readonly clock = inject(Clock);
    }
    class Breaks {
      readonly clock = inject(Clock);
      onModuleInit() {
        throw new Error('breaks');
      }
    }
    @Module({ providers: [UsesClock] })
    class Ok {}
    @Module({ providers: [Breaks] })
    class Failing {}
    @Module({ imports: [AppModule, ClockModule] })
    class Root {}

    const ctx = await Bunavel.createApplicationContext(Root, { logger: false });
    const loader = ctx.get(LazyModuleLoader);

    await loader.load(() => Ok);
    // Built for the load's module: it gets the load's init hooks.
    expect(log).toEqual(['Clock.onModuleInit', 'Clock.onApplicationBootstrap']);
    log.length = 0;
    await expect(loader.load(() => Failing)).rejects.toThrow('breaks');
    // The failed load's own Clock initialized, so it is torn down and dropped with it.
    expect(log).toEqual(['Clock.onModuleInit', 'Clock.onModuleDestroy']);
    log.length = 0;
    await ctx.close();
    // Only the successful load's Clock is left to shut down.
    expect(log).toEqual(['Clock.onModuleDestroy']);
  });
});
