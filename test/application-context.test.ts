import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Injectable,
  InjectionToken,
  Module,
  ModuleSelection,
  REQUEST,
  RequestScope,
  SHUTDOWN_SIGNAL,
  Scope,
  StandaloneApplicationContext,
  inject,
} from 'bunavel';

const log: string[] = [];

afterEach(() => {
  log.length = 0;
});

function hooks(name: string) {
  return class {
    onModuleInit() {
      log.push(`${name}.onModuleInit`);
    }
    onApplicationBootstrap() {
      log.push(`${name}.onApplicationBootstrap`);
    }
    beforeShutdown(signal?: string) {
      log.push(`${name}.beforeShutdown:${signal ?? '-'}`);
    }
    onModuleDestroy() {
      log.push(`${name}.onModuleDestroy`);
    }
    beforeApplicationShutdown(signal?: string) {
      log.push(`${name}.beforeApplicationShutdown:${signal ?? '-'}`);
    }
    onApplicationShutdown(signal?: string) {
      log.push(`${name}.onApplicationShutdown:${signal ?? '-'}`);
    }
  };
}

@Injectable()
class Db extends hooks('Db') {}
@Injectable()
class Repo extends hooks('Repo') {
  readonly db = inject(Db);
}
@Module({ providers: [Db], exports: [Db] })
class DbModule {}
@Module({ imports: [DbModule], providers: [Repo] })
class AppModule {}

describe('Bunavel.createApplicationContext: lifecycle', () => {
  test('boots without a server: onModuleInit then onApplicationBootstrap, in dependency order', async () => {
    const ctx = await Bunavel.createApplicationContext(AppModule);

    expect(ctx).toBeInstanceOf(StandaloneApplicationContext);
    expect(log).toEqual([
      'Db.onModuleInit',
      'Repo.onModuleInit',
      'Db.onApplicationBootstrap',
      'Repo.onApplicationBootstrap',
    ]);
    expect(ctx.get(Repo).db).toBe(ctx.get(Db));
    log.length = 0;
    await ctx.close('SIGTERM');
    // Dependents first on the way down; beforeShutdown runs concurrently (order not promised).
    expect(log.filter((l) => !l.includes('beforeShutdown'))).toEqual([
      'Repo.onModuleDestroy',
      'Db.onModuleDestroy',
      'Repo.beforeApplicationShutdown:SIGTERM',
      'Db.beforeApplicationShutdown:SIGTERM',
      'Repo.onApplicationShutdown:SIGTERM',
      'Db.onApplicationShutdown:SIGTERM',
    ]);
    expect(log.filter((l) => l.includes('beforeShutdown')).sort()).toEqual([
      'Db.beforeShutdown:SIGTERM',
      'Repo.beforeShutdown:SIGTERM',
    ]);
  });

  test('close() is idempotent and aborts SHUTDOWN_SIGNAL', async () => {
    const ctx = await Bunavel.createApplicationContext(AppModule);
    const signal = ctx.get(SHUTDOWN_SIGNAL);

    expect(signal.aborted).toBe(false);
    const a = ctx.close();
    const b = ctx.close();

    await Promise.all([a, b]);
    expect(signal.aborted).toBe(true);
    expect(log.filter((l) => l.startsWith('Db.onApplicationShutdown'))).toHaveLength(1);
  });

  test('await using closes the context at the end of the block', async () => {
    {
      await using ctx = await Bunavel.createApplicationContext(AppModule);
      expect(ctx.get(Db)).toBeInstanceOf(Db);
      expect(log).not.toContain('Db.onApplicationShutdown:-');
    }

    expect(log).toContain('Db.onApplicationShutdown:-');
  });

  test('a failing boot tears down what was built and rejects (abortOnError: false)', async () => {
    @Injectable()
    class Breaks {
      readonly db = inject(Db);
      onApplicationBootstrap() {
        throw new Error('boom');
      }
    }
    @Module({ imports: [DbModule], providers: [Breaks] })
    class Broken {}
    await expect(Bunavel.createApplicationContext(Broken)).rejects.toThrow('boom');
    expect(log).toContain('Db.onModuleDestroy');
    expect(log).toContain('Db.onApplicationShutdown:-');
  });

  test('a provider that throws while building rejects; built ones without onModuleInit are shut down', async () => {
    @Injectable()
    class Pool {
      onApplicationShutdown() {
        log.push('Pool.onApplicationShutdown');
      }
    }
    @Injectable()
    class Throws {
      readonly db = inject(Db);
      readonly pool = inject(Pool);
      constructor() {
        throw new Error('ctor failed');
      }
    }
    @Module({ imports: [DbModule], providers: [Pool, Throws] })
    class Broken {}
    await expect(Bunavel.createApplicationContext(Broken)).rejects.toThrow('ctor failed');
    expect(log).toContain('Pool.onApplicationShutdown');
    // Db has an onModuleInit that never ran: it isn't torn down.
    expect(log).not.toContain('Db.onApplicationShutdown:-');
  });

  test('logger: lifecycle hook errors go to the given logger; false silences them', async () => {
    const lines: string[] = [];

    @Injectable()
    class Flaky {
      onApplicationShutdown() {
        throw new Error('shutdown hook failed');
      }
    }
    @Module({ providers: [Flaky] })
    class M {}
    const logger = {
      debug() {},
      log() {},
      warn(m: string) {
        lines.push(m);
      },
      error(m: string) {
        lines.push(m);
      },
    };
    const ctx = await Bunavel.createApplicationContext(M, { logger });

    await ctx.close();
    expect(lines.join('\n')).toContain('Flaky');

    const original = console.error;
    const printed: unknown[] = [];

    console.error = (...args: unknown[]) => printed.push(args);

    try {
      const silent = await Bunavel.createApplicationContext(M, { logger: false });

      await silent.close();
    } finally {
      console.error = original;
    }

    expect(printed).toEqual([]);
  });

  test('a logger without the four methods is refused', async () => {
    await expect(
      Bunavel.createApplicationContext(AppModule, { logger: { log() {} } as never }),
    ).rejects.toThrow('logger must have debug(), log(), warn() and error()');
  });
});

describe('get(), resolve() and select()', () => {
  const HIDDEN = new InjectionToken<string>('HIDDEN');
  const SHARED = new InjectionToken<string>('SHARED');

  @Injectable({ scope: Scope.REQUEST })
  class PerRequest {
    static destroyed = 0;
    readonly request = inject(REQUEST, { optional: true });
    readonly id = crypto.randomUUID();
    onRequestDestroy() {
      PerRequest.destroyed++;
    }
  }
  @Injectable({ scope: Scope.TRANSIENT })
  class Fresh {
    readonly id = crypto.randomUUID();
  }
  @Module({
    providers: [
      { provide: HIDDEN, useValue: 'inner, not exported' },
      { provide: SHARED, useValue: 'inner' },
    ],
    exports: [SHARED],
  })
  class InnerModule {}
  @Module({ imports: [InnerModule], providers: [PerRequest, Fresh] })
  class Root {}

  test('get() sees the root module, then any module; strict sees only the root own providers', async () => {
    await using ctx = await Bunavel.createApplicationContext(Root);
    expect(ctx.get(SHARED)).toBe('inner');
    expect(ctx.get(HIDDEN)).toBe('inner, not exported');
    expect(() => ctx.get(SHARED, { strict: true })).toThrow(/among the providers of Root/);
    expect(ctx.get(Fresh, { strict: true })).toBeInstanceOf(Fresh);
    expect(() => ctx.get(new InjectionToken('NOPE'))).toThrow(/Cannot find InjectionToken\(NOPE\)/);
  });

  test('select(Module) looks from inside that module', async () => {
    await using ctx = await Bunavel.createApplicationContext(Root);
    const inner = ctx.select(InnerModule);

    expect(inner).toBeInstanceOf(ModuleSelection);
    expect(inner.get(HIDDEN, { strict: true })).toBe('inner, not exported');
    expect(() => inner.get(Fresh, { strict: true })).toThrow(/among the providers of InnerModule/);
    expect(inner.select(Root).get(Fresh)).toBeInstanceOf(Fresh);
    class NotImported {}
    expect(() => ctx.select(NotImported)).toThrow('NotImported is not a module of this app');
  });

  test('transients: a new instance per get() and per resolve()', async () => {
    await using ctx = await Bunavel.createApplicationContext(Root);
    expect(ctx.get(Fresh).id).not.toBe(ctx.get(Fresh).id);
    expect(ctx.resolve(Fresh).id).not.toBe(ctx.resolve(Fresh).id);
  });

  test('request scope: get() refuses, resolve() gives a fresh scope per call, ended by close()', async () => {
    PerRequest.destroyed = 0;
    const ctx = await Bunavel.createApplicationContext(Root);

    expect(() => ctx.get(PerRequest)).toThrow();
    const a = ctx.resolve(PerRequest);
    const b = ctx.resolve(PerRequest);

    expect(a).toBeInstanceOf(PerRequest);
    expect(a.id).not.toBe(b.id);
    expect(PerRequest.destroyed).toBe(0);
    await ctx.close();
    expect(PerRequest.destroyed).toBe(2);
  });

  test('request scope: a scope passed in is shared, carries REQUEST, and is ended by its owner', async () => {
    PerRequest.destroyed = 0;
    await using ctx = await Bunavel.createApplicationContext(Root);
    const scope = new RequestScope({ job: 42 });
    const a = ctx.resolve(PerRequest, scope);

    expect(ctx.resolve(PerRequest, scope)).toBe(a);
    expect(a.request as unknown).toEqual({ job: 42 });
    await scope.end();
    expect(PerRequest.destroyed).toBe(1);
    expect(() => ctx.resolve(PerRequest, {} as RequestScope)).toThrow('must be a RequestScope');
  });
});

describe('process-level behavior', () => {
  const fixture = `${import.meta.dir}/fixtures/application-context-script.ts`;

  test('enableShutdownHooks(): SIGTERM runs the shutdown sequence, then exits 0', async () => {
    const proc = Bun.spawn(['bun', fixture, 'signal'], { stdout: 'pipe', stderr: 'pipe' });
    const reader = proc.stdout.getReader();
    let out = '';

    while (!out.includes('ready')) {
      const { value, done } = await reader.read();

      if (done) break;

      out += new TextDecoder().decode(value);
    }

    proc.kill('SIGTERM');

    for (;;) {
      const { value, done } = await reader.read();

      if (done) break;

      out += new TextDecoder().decode(value);
    }

    expect(await proc.exited).toBe(0);
    expect(out).toContain('beforeApplicationShutdown:SIGTERM');
    expect(out).toContain('onApplicationShutdown:SIGTERM');
  }, 15_000);

  test('abortOnError: true logs the error and exits 1', async () => {
    const proc = Bun.spawn(['bun', fixture, 'abort'], { stdout: 'pipe', stderr: 'pipe' });
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    expect(code).toBe(1);
    expect(stderr).toContain('application context failed to start');
    expect(stderr).toContain('boot failed');
    expect(stdout).toContain('onApplicationShutdown');
    expect(stdout).not.toContain('unreachable');
  }, 15_000);
});
