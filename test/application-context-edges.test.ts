// Edge cases of Bunavel.createApplicationContext(): failed boots, ambiguous lookups, scopes
// and calls after close().
import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  type DynamicModule,
  Injectable,
  InjectionToken,
  Module,
  RequestScope,
  Scope,
  type StandaloneApplicationContext,
} from 'bunavel';

const fixture = `${import.meta.dir}/fixtures/application-context-script.ts`;

async function run(mode: string) {
  const proc = Bun.spawn(['bun', fixture, mode], { stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);

  return { code, stdout, stderr };
}

describe('failed boots', () => {
  test('only instances whose onModuleInit completed are torn down', async () => {
    const log: string[] = [];

    @Injectable()
    class Ready {
      onModuleInit() {}
      onModuleDestroy() {
        log.push('Ready.onModuleDestroy');
      }
      onApplicationShutdown() {
        log.push('Ready.onApplicationShutdown');
      }
    }
    @Injectable()
    class Plain {
      onApplicationShutdown() {
        log.push('Plain.onApplicationShutdown');
      }
    }
    @Injectable()
    class Fails {
      readonly deps = [Ready, Plain];
      onModuleInit() {
        throw new Error('init failed');
      }
      onModuleDestroy() {
        log.push('Fails.onModuleDestroy');
      }
      onApplicationShutdown() {
        log.push('Fails.onApplicationShutdown');
      }
    }
    @Injectable()
    class NeverInit {
      onModuleInit() {
        log.push('NeverInit.onModuleInit');
      }
      onApplicationShutdown() {
        log.push('NeverInit.onApplicationShutdown');
      }
    }
    @Module({ providers: [Ready, Plain, Fails, NeverInit] })
    class M {}
    await expect(Bunavel.createApplicationContext(M, { logger: false })).rejects.toThrow(
      'init failed',
    );
    expect(log).toContain('Ready.onModuleDestroy');
    expect(log).toContain('Ready.onApplicationShutdown');
    expect(log).toContain('Plain.onApplicationShutdown');
    expect(log.some((l) => l.startsWith('Fails.'))).toBe(false);
    expect(log.some((l) => l.startsWith('NeverInit.'))).toBe(false);
  });

  test('a failure in onApplicationBootstrap skips beforeShutdown (no pre-stop delay)', async () => {
    const log: string[] = [];

    @Injectable()
    class Delays {
      async beforeShutdown() {
        log.push('beforeShutdown');
        await Bun.sleep(5000);
      }
      onApplicationShutdown() {
        log.push('onApplicationShutdown');
      }
      onApplicationBootstrap() {
        throw new Error('bootstrap failed');
      }
    }
    @Module({ providers: [Delays] })
    class M {}
    const started = Date.now();

    await expect(Bunavel.createApplicationContext(M, { logger: false })).rejects.toThrow(
      'bootstrap failed',
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(log).toEqual(['onApplicationShutdown']);
  });

  test('abortOnError with logger: false still writes the error to stderr', async () => {
    const { code, stderr } = await run('abort-silent');

    expect(code).toBe(1);
    expect(stderr).toContain('application context failed to start');
    expect(stderr).toContain('boot failed');
  }, 15_000);

  test('abortOnError exits 1 even when a shutdown hook never settles', async () => {
    const { code, stderr, stdout } = await run('hang');

    expect(code).toBe(1);
    expect(stderr).toContain('boot failed');
    expect(stderr).toContain('giving up on it');
    expect(stdout).not.toContain('unreachable');
  }, 25_000);

  test('logger: null is refused clearly', async () => {
    @Module({})
    class M {}
    await expect(Bunavel.createApplicationContext(M, { logger: null as never })).rejects.toThrow(
      'logger must be a logger object, a forContext() factory or false',
    );
  });
});

describe('ambiguity', () => {
  const TOKEN = new InjectionToken<string>('TOKEN');

  @Module({})
  class Feature {
    static for(name: string): DynamicModule {
      return { module: Feature, providers: [{ provide: TOKEN, useValue: name }] };
    }
  }

  test('a token held by several modules, visible from none, must be selected', async () => {
    const a = Feature.for('a');
    const b = Feature.for('b');

    @Module({ imports: [a, b] })
    class Root {}
    await using ctx = await Bunavel.createApplicationContext(Root);
    expect(() => ctx.get(TOKEN)).toThrow(/provided by 2 modules .*select\(\)/);
    expect(() => ctx.select(Feature)).toThrow(/2 instances of Feature/);
    expect(ctx.select(a).get(TOKEN)).toBe('a');
    expect(ctx.select(b).get(TOKEN, { strict: true })).toBe('b');
    expect(() => ctx.select(Feature.for('c'))).toThrow(/isn't imported by this app/);
  });
});

describe('resolve() scopes', () => {
  @Injectable({ scope: Scope.REQUEST })
  class WithHook {
    static ended = 0;
    onRequestDestroy() {
      WithHook.ended++;
    }
  }
  @Injectable({ scope: Scope.REQUEST })
  class NoHook {}
  @Injectable()
  class Single {}
  @Module({ providers: [WithHook, NoHook, Single] })
  class Root {}

  const held = (ctx: object) => (ctx as unknown as { scopes: Set<RequestScope> }).scopes.size;

  test('scopes are kept only when ending them has work to do', async () => {
    WithHook.ended = 0;
    const ctx = await Bunavel.createApplicationContext(Root);

    expect(ctx.resolve(Single)).toBe(ctx.get(Single));
    ctx.resolve(NoHook);
    expect(() => ctx.resolve(new InjectionToken('MISSING'))).toThrow();
    expect(held(ctx)).toBe(0);
    ctx.resolve(WithHook);
    expect(held(ctx)).toBe(1);
    // A scope the caller passed is theirs, not kept.
    ctx.resolve(WithHook, new RequestScope());
    expect(held(ctx)).toBe(1);
    await ctx.close();
    expect(WithHook.ended).toBe(1);
  });

  test('jobs draining in beforeApplicationShutdown can still resolve', async () => {
    WithHook.ended = 0;
    const seen: unknown[] = [];
    let ctx!: StandaloneApplicationContext;

    @Injectable()
    class Drainer {
      beforeApplicationShutdown() {
        seen.push(
          ctx.resolve(Single),
          ctx.resolve(WithHook),
          ctx.resolve(NoHook, new RequestScope()),
        );
      }
    }
    @Module({ providers: [WithHook, NoHook, Single, Drainer] })
    class Draining {}
    ctx = await Bunavel.createApplicationContext(Draining);
    await ctx.close();
    expect(seen[0]).toBeInstanceOf(Single);
    expect(seen[1]).toBeInstanceOf(WithHook);
    expect(seen[2]).toBeInstanceOf(NoHook);
    // The scope made during the drain was still ended by close().
    expect(WithHook.ended).toBe(1);
  });

  test('after close() ended its scopes, only a scope of its own is refused', async () => {
    const ctx = await Bunavel.createApplicationContext(Root);

    await ctx.close();
    expect(ctx.resolve(Single)).toBeInstanceOf(Single);
    expect(ctx.resolve(NoHook, new RequestScope())).toBeInstanceOf(NoHook);
    expect(() => ctx.resolve(WithHook)).toThrow(/closed its request scopes/);
    expect(() => ctx.select(Root).resolve(NoHook)).toThrow(/closed its request scopes/);
  });
});
