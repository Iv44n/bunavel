// LazyModuleLoader: every transient built in a load's async context is the load's, however
// it is reached (a chain of transients, a factory's inject list, a get() in a hook), so it
// gets the load's init hooks and is torn down if the load fails.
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

@Injectable({ scope: Scope.TRANSIENT })
class Inner extends logged('Inner') {}
@Injectable({ scope: Scope.TRANSIENT })
class Outer extends logged('Outer') {
  readonly inner = inject(Inner);
}
/** An app module exporting transients, visible everywhere. */
@Module({ providers: [Inner, Outer], exports: [Inner, Outer], global: true })
class TransientsModule {}

const boot = () => Bunavel.createApplicationContext(TransientsModule, { logger: false });

describe("LazyModuleLoader: transients are the load's", () => {
  test('a chain of app transients a lazy provider injects', async () => {
    class UsesOuter {
      readonly outer = inject(Outer);
    }
    @Module({ providers: [UsesOuter] })
    class Lazy {}
    await using ctx = await boot();
    await ctx.get(LazyModuleLoader).load(() => Lazy);
    expect(log).toEqual([
      'Inner.onModuleInit',
      'Outer.onModuleInit',
      'Inner.onApplicationBootstrap',
      'Outer.onApplicationBootstrap',
    ]);
  });

  test("a factory's inject list, torn down when the load fails", async () => {
    const VIA = new InjectionToken<{ inner: Inner }>('VIA');

    class Breaks {
      readonly via = inject(VIA);
      onModuleInit() {
        throw new Error('breaks');
      }
    }
    @Module({
      providers: [
        { provide: VIA, inject: [Inner], useFactory: (inner: Inner) => ({ inner }) },
        Breaks,
      ],
    })
    class Failing {}
    await using ctx = await boot();
    await expect(ctx.get(LazyModuleLoader).load(() => Failing)).rejects.toThrow('breaks');
    expect(log).toEqual(['Inner.onModuleInit', 'Inner.onModuleDestroy']);
  });

  test('one a hook fetches gets onModuleInit before onApplicationBootstrap', async () => {
    class Fetches extends logged('Fetches') {
      private readonly ref = inject(ModuleRef);
      fetched: Inner | undefined;
      override onModuleInit() {
        super.onModuleInit();
        this.fetched = this.ref.get(Inner);
      }
    }
    @Module({ providers: [Fetches] })
    class Lazy {}
    const ctx = await boot();

    await ctx.get(LazyModuleLoader).load(() => Lazy);
    expect(log).toEqual([
      'Fetches.onModuleInit',
      'Inner.onModuleInit',
      'Fetches.onApplicationBootstrap',
      'Inner.onApplicationBootstrap',
    ]);
    log.length = 0;
    await ctx.close();
    expect(log).toEqual(['Inner.onModuleDestroy', 'Fetches.onModuleDestroy']);
  });
});
