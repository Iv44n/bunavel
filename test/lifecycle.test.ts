import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Controller,
  Get,
  InjectionToken,
  Module,
  UseGuards,
  inject,
  type CanActivate,
  type DynamicModule,
  type ExceptionFilter,
  SHUTDOWN_SIGNAL,
  SetMetadata,
  type Context,
} from 'bunavel';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const original = console.error;

  console.error = () => {};

  try {
    return await fn();
  } finally {
    console.error = original;
  }
};

function wsUrl(base: URL, path: string): URL {
  const u = new URL(path, base);

  u.protocol = 'ws:';

  return u;
}

function open(url: URL): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);

    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('connection failed'));
  });
}

function nextMessage(ws: WebSocket): Promise<{ event: string; data: unknown }> {
  return new Promise((r) =>
    ws.addEventListener('message', (e) => r(JSON.parse(String(e.data))), { once: true }),
  );
}

@WebSocketGateway('/ws')
class EchoGateway {
  @SubscribeMessage('echo')
  echo(ctx: WsCtx) {
    return ctx.data;
  }

  @SubscribeMessage('bigint')
  async bigint() {
    return { n: 1n };
  }
}

describe('shutdown', () => {
  test('close() finishes while a WebSocket is connected and still runs shutdown hooks', async () => {
    const calls: string[] = [];

    class Pool {
      onApplicationShutdown() {
        calls.push('pool');
      }
    }
    @Module({ providers: [Pool, EchoGateway] })
    class M {}
    const app = await Bunavel.create(M);
    const server = await listenLocal(app, { reusePort: false });
    const ws = await open(wsUrl(server.url, '/ws'));
    const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
    const start = performance.now();

    await app.close();
    expect(performance.now() - start).toBeLessThan(2000);
    expect(await closed).toBe(1001);
    expect(calls).toEqual(['pool']);
  });

  test('a throwing shutdown hook does not stop the others; close() is idempotent', async () => {
    const calls: string[] = [];

    class Db {
      onApplicationShutdown() {
        calls.push('db');
      }
    }
    class Users {
      db = inject(Db);
      onApplicationShutdown() {
        throw new Error('flush failed');
      }
    }
    @Module({ providers: [Db, Users] })
    class M {}
    const app = await Bunavel.create(M);

    await quiet(async () => {
      const a = app.close('SIGTERM');
      const b = app.close('SIGINT');

      expect(a).toBe(b);
      await a;
    });
    expect(calls).toEqual(['db']);
  });

  test('dependents shut down before dependencies, including global modules', async () => {
    const calls: string[] = [];

    class Pool {
      onApplicationShutdown() {
        calls.push('pool');
      }
    }
    @Module({ providers: [Pool], exports: [Pool], global: true })
    class PoolModule {}
    class Users {
      pool = inject(Pool);
      onApplicationShutdown() {
        calls.push('users');
      }
    }
    @Module({ providers: [Users] })
    class UsersModule {}
    // UsersModule listed first: module order alone would shut Pool down first.
    @Module({ imports: [UsersModule, PoolModule] })
    class M {}
    const app = await Bunavel.create(M);

    await app.close();
    expect(calls).toEqual(['users', 'pool']);
  });
});

describe('lifecycle', () => {
  test('init() runs bootstrap hooks without listen()', async () => {
    let booted = 0;

    class Worker {
      onApplicationBootstrap() {
        booted++;
      }
    }
    @Module({ providers: [Worker] })
    class M {}
    const app = await Bunavel.create(M);

    await app.init();
    await app.init();
    expect(booted).toBe(1);
    await app.close();
  });

  test('an alias (useExisting) does not run hooks twice', async () => {
    let inits = 0;

    class B {
      onModuleInit() {
        inits++;
      }
    }
    const ALIAS = new InjectionToken<B>('ALIAS');

    @Module({ providers: [B, { provide: ALIAS, useExisting: B }] })
    class M {}
    await Bunavel.create(M);
    expect(inits).toBe(1);
  });
});

describe('DI', () => {
  test('factory resolution does not depend on import order', async () => {
    const CFG = new InjectionToken<{ url: string }>('CFG');

    @Module({})
    class ConfigModule {
      static forRoot(): DynamicModule {
        return {
          module: ConfigModule,
          global: true,
          providers: [{ provide: CFG, useFactory: async () => ({ url: 'x' }) }],
          exports: [CFG],
        };
      }
    }
    class Settings {
      url = inject(CFG).url;
    }
    const CONN = new InjectionToken<string>('CONN');

    @Module({
      providers: [
        Settings,
        { provide: CONN, useFactory: (s: Settings) => `conn:${s.url}`, inject: [Settings] },
      ],
      exports: [CONN],
    })
    class DbModule {}
    // DbModule before ConfigModule used to fail with "factory has not been resolved yet".
    @Module({ imports: [DbModule, ConfigModule.forRoot()] })
    class M {}
    const app = await Bunavel.create(M);

    expect(app.get(CONN)).toBe('conn:x');
  });

  test('re-exporting a forRoot() import by class works', async () => {
    const TOKEN = new InjectionToken<number>('TOKEN');

    @Module({})
    class Lib {
      static forRoot(): DynamicModule {
        return { module: Lib, providers: [{ provide: TOKEN, useValue: 42 }], exports: [TOKEN] };
      }
    }
    @Module({ imports: [Lib.forRoot()], exports: [Lib] })
    class Shared {}
    class Consumer {
      n = inject(TOKEN);
    }
    @Module({ imports: [Shared], providers: [Consumer] })
    class M {}
    const app = await Bunavel.create(M);

    expect(app.get(Consumer).n).toBe(42);
  });

  test('a failed factory can be retried without a bogus circular-dependency error', async () => {
    let attempts = 0;
    const FLAKY = new InjectionToken<string>('FLAKY');

    @Module({
      providers: [
        {
          provide: FLAKY,
          useFactory: async () => {
            attempts++;
            throw new Error('down');
          },
        },
      ],
    })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow('down');
    await expect(Bunavel.create(M)).rejects.toThrow('down');
    expect(attempts).toBe(2);
  });
});

describe('HTTP', () => {
  test('async handler whose result cannot be serialized still goes through filters', async () => {
    @Catch()
    class Teapot implements ExceptionFilter {
      catch() {
        return new Response('teapot', { status: 418 });
      }
    }
    @Controller()
    class C {
      @Get('/sync')
      sync() {
        return { n: 1n };
      }
      @Get('/async')
      async async() {
        return { n: 1n };
      }
    }
    @Module({ controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalFilters(Teapot);
    const server = await listenLocal(app, { reusePort: false });

    expect((await fetch(new URL('/sync', server.url))).status).toBe(418);
    expect((await fetch(new URL('/async', server.url))).status).toBe(418);
    await app.close();
  });
});

describe('gateways', () => {
  test('global guards protect gateway upgrades', async () => {
    class DenyAll implements CanActivate {
      canActivate() {
        return false;
      }
    }
    @Module({ providers: [EchoGateway] })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(DenyAll);
    const server = await listenLocal(app, { reusePort: false });

    await expect(open(wsUrl(server.url, '/ws'))).rejects.toThrow();
    await app.close();
  });

  test('payload limits are per gateway', async () => {
    @WebSocketGateway('/small', { maxPayloadLength: 64 })
    class Small {
      @SubscribeMessage('echo')
      echo(ctx: WsCtx) {
        return ctx.data;
      }
    }
    @Module({ providers: [Small, EchoGateway] })
    class M {}
    const app = await Bunavel.create(M);
    const server = await listenLocal(app, { reusePort: false });
    const big = 'x'.repeat(500);

    // The unrestricted gateway is not limited by the small one's setting.
    const echo = await open(wsUrl(server.url, '/ws'));
    const reply = nextMessage(echo);

    echo.send(JSON.stringify({ event: 'echo', data: big }));
    expect(await reply).toEqual({ event: 'echo', data: big });
    echo.close();

    const small = await open(wsUrl(server.url, '/small'));
    const closed = new Promise<number>((r) => (small.onclose = (e) => r(e.code)));

    small.send(JSON.stringify({ event: 'echo', data: big }));
    expect(await closed).toBe(1009);
    await app.close();
  });

  test('an async handler error becomes an exception event, not an unhandled rejection', async () => {
    @Module({ providers: [EchoGateway] })
    class M {}
    const app = await Bunavel.create(M);
    const server = await listenLocal(app, { reusePort: false });
    const ws = await open(wsUrl(server.url, '/ws'));
    const msg = await quiet(async () => {
      const p = nextMessage(ws);

      ws.send(JSON.stringify({ event: 'bigint' }));

      return p;
    });

    expect(msg).toMatchObject({ event: 'exception', data: { status: 'error' } });
    ws.close();
    await app.close();
  });

  test('method-level guards on gateway messages run on each message', async () => {
    class Deny implements CanActivate {
      canActivate() {
        return false;
      }
    }
    @WebSocketGateway('/g')
    class Guarded {
      @SubscribeMessage('x')
      @UseGuards(Deny)
      x() {
        return 'never';
      }
    }
    @Module({ providers: [Guarded] })
    class M {}
    const app = await Bunavel.create(M);
    const server = await listenLocal(app, { reusePort: false });
    const ws = await open(wsUrl(server.url, '/g'));
    const reply = nextMessage(ws);

    ws.send(JSON.stringify({ event: 'x' }));
    expect(await reply).toEqual({
      event: 'exception',
      data: { status: 'error', message: 'Forbidden resource' },
    });
    ws.close();
    await app.close();
  });
});

describe('second review fixes', () => {
  test('close() does not keep the process alive afterwards', async () => {
    const script = `
      import { Bunavel, Module } from 'bunavel';
      @Module({}) class M {}
      const app = await Bunavel.create(M);
      await app.listen({ port: 0, hostname: '127.0.0.1', reusePort: false });
      await app.close();
    `;
    const file = `${import.meta.dir}/.tmp-close-exit.ts`;

    await Bun.write(file, script);

    try {
      const start = performance.now();
      const proc = Bun.spawn(['bun', file], { stdout: 'ignore', stderr: 'pipe' });

      expect(await proc.exited).toBe(0);
      expect(performance.now() - start).toBeLessThan(3000);
    } finally {
      await Bun.file(file).delete();
    }
  });

  test('shutdown phases: destroy → beforeShutdown → shutdown, across all providers', async () => {
    const calls: string[] = [];

    class Conn {
      onApplicationShutdown() {
        calls.push('conn.shutdown');
      }
    }
    // Constructed after Conn and unrelated to it, like the scheduler and a SQL pool.
    class Jobs {
      onModuleDestroy() {
        calls.push('jobs.destroy');
      }
      beforeApplicationShutdown() {
        calls.push('jobs.before');
      }
    }
    @Module({ providers: [Conn, Jobs] })
    class M {}
    const app = await Bunavel.create(M);

    await app.close();
    expect(calls).toEqual(['jobs.destroy', 'jobs.before', 'conn.shutdown']);
  });

  test("a per-gateway limit above Bun's 16 MB default reaches Bun", async () => {
    @WebSocketGateway('/big', { maxPayloadLength: 32 * 1024 * 1024 })
    class Big {
      @SubscribeMessage('len')
      len(ctx: WsCtx) {
        return (ctx.data as string).length;
      }
    }
    @Module({ providers: [Big] })
    class M {}
    const app = await Bunavel.create(M);
    const server = await listenLocal(app, { reusePort: false });
    const ws = await open(wsUrl(server.url, '/big'));
    const reply = nextMessage(ws);
    const size = 17 * 1024 * 1024;

    ws.send(JSON.stringify({ event: 'len', data: 'x'.repeat(size) }));
    expect(await reply).toEqual({ event: 'len', data: size });
    ws.close();
    await app.close();
  });

  test('global guards on upgrades see the gateway class metadata', async () => {
    const PUBLIC = Symbol('public');

    class Auth implements CanActivate {
      canActivate(ctx: Context) {
        return ctx.route.metadata.get(PUBLIC) === true;
      }
    }
    @WebSocketGateway('/public')
    @SetMetadata(PUBLIC, true)
    class PublicGateway {
      @SubscribeMessage('ping')
      ping() {
        return 'pong';
      }
    }
    @Module({ providers: [PublicGateway] })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(Auth);
    const server = await listenLocal(app, { reusePort: false });
    const ws = await open(wsUrl(server.url, '/public'));

    ws.close();
    await app.close();
  });

  test('a class injecting a factory is constructed once, regardless of import order', async () => {
    let constructed = 0;
    const CFG = new InjectionToken<{ url: string }>('CFG');

    @Module({})
    class ConfigModule {
      static forRoot(): DynamicModule {
        return {
          module: ConfigModule,
          global: true,
          providers: [{ provide: CFG, useFactory: async () => ({ url: 'x' }) }],
          exports: [CFG],
        };
      }
    }
    class Settings {
      constructor() {
        constructed++;
      }
      url = inject(CFG).url;
    }
    const CONN = new InjectionToken<string>('CONN');

    @Module({
      providers: [
        Settings,
        { provide: CONN, useFactory: (s: Settings) => s.url, inject: [Settings] },
      ],
      exports: [CONN],
    })
    class DbModule {}
    @Module({ imports: [DbModule, ConfigModule.forRoot()] })
    class M {}
    await Bunavel.create(M);
    expect(constructed).toBe(1);
  });

  test('re-export by class picks the dynamic import even when the class is also imported statically elsewhere', async () => {
    const TOKEN = new InjectionToken<number>('TOKEN');

    @Module({})
    class Lib {
      static forRoot(): DynamicModule {
        return { module: Lib, providers: [{ provide: TOKEN, useValue: 7 }], exports: [TOKEN] };
      }
    }
    @Module({ imports: [Lib] })
    class Other {}
    @Module({ imports: [Lib.forRoot()], exports: [Lib] })
    class Shared {}
    class Consumer {
      n = inject(TOKEN);
    }
    @Module({ imports: [Other, Shared], providers: [Consumer] })
    class M {}
    const app = await Bunavel.create(M);

    expect(app.get(Consumer).n).toBe(7);
  });
});

describe('third review fixes', () => {
  test('close() during listen() leaves no server bound', async () => {
    let releaseBootstrap!: () => void;

    class Slow {
      onApplicationBootstrap() {
        return new Promise<void>((r) => (releaseBootstrap = r));
      }
    }
    @Module({ providers: [Slow] })
    class M {}
    const app = await Bunavel.create(M);
    const port = 41000 + Math.floor(Math.random() * 1000);
    const listening = app.listen({ port, reusePort: false });

    await Bun.sleep(10);
    const closing = app.close();

    releaseBootstrap();
    await expect(listening).rejects.toThrow(/closed before it started listening/);
    await closing;
    // The port is free: nothing was bound.
    const probe = Bun.serve({ port, fetch: () => new Response('ok') });

    probe.stop(true);
  });

  test('SHUTDOWN_SIGNAL aborts when close() is called, so a bootstrap wait can end', async () => {
    const seen: string[] = [];

    class WaitsForBroker {
      private readonly shutdown = inject(SHUTDOWN_SIGNAL);
      onApplicationBootstrap() {
        // Waits on something outside the app that never answers, unless the app closes.
        return new Promise<void>((_, reject) => {
          this.shutdown.addEventListener('abort', () => {
            seen.push(String(this.shutdown.reason));
            reject(new Error('closed while waiting for the broker'));
          });
        });
      }
    }
    @Module({ providers: [WaitsForBroker] })
    class M {}
    const app = await Bunavel.create(M);

    expect(app.get(SHUTDOWN_SIGNAL).aborted).toBe(false);
    const init = app.init();

    await Bun.sleep(10);
    await app.close('SIGTERM'); // returns: shutdown doesn't wait forever for init()
    await expect(init).rejects.toThrow('closed while waiting for the broker');
    expect(seen).toEqual(['SIGTERM']);
    expect(app.get(SHUTDOWN_SIGNAL).aborted).toBe(true);
  });

  test('an upgrade that completes after shutdown starts gets neither connect nor disconnect hooks', async () => {
    const events: string[] = [];
    let release!: () => void;
    let entered!: () => void;
    const guardEntered = new Promise<void>((r) => (entered = r));

    class SlowGuard implements CanActivate {
      async canActivate() {
        const released = new Promise<void>((r) => (release = r));

        entered();
        await released;

        return true;
      }
    }
    @WebSocketGateway('/slow')
    @UseGuards(SlowGuard)
    class SlowGateway {
      handleConnection() {
        events.push('connect');
      }
      handleDisconnect() {
        events.push('disconnect');
      }
    }
    @Module({ providers: [SlowGateway] })
    class M {}
    const app = await Bunavel.create(M);

    app.shutdownTimeout = 500;
    const server = await listenLocal(app, { reusePort: false });
    const ws = new WebSocket(wsUrl(server.url, '/slow'));
    const closed = new Promise<void>((r) => (ws.onclose = () => r()));

    await guardEntered; // the upgrade is in flight (not a fixed wait for the handshake)
    const closing = app.close();

    await Bun.sleep(5);
    release();
    await closing;
    await closed;
    expect(events).toEqual([]);
  });

  test('a failed init() can be retried', async () => {
    let attempts = 0;

    class Flaky {
      onApplicationBootstrap() {
        if (++attempts === 1) throw new Error('transient');
      }
    }
    @Module({ providers: [Flaky] })
    class M {}
    const app = await Bunavel.create(M);

    await expect(app.init()).rejects.toThrow('transient');
    await app.init();
    expect(attempts).toBe(2);
    await app.close();
  });

  test('invalid maxPayloadLength fails at decoration time', () => {
    expect(() => WebSocketGateway('/x', { maxPayloadLength: 0 })).toThrow(/positive integer/);
    expect(() => WebSocketGateway('/x', { maxPayloadLength: Number.NaN })).toThrow(
      /positive integer/,
    );
  });
});

test('enableShutdownHooks: a second SIGINT waits for the shutdown already running', async () => {
  const proc = Bun.spawn([process.execPath, `${import.meta.dir}/fixtures/shutdown-twice.ts`], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const reader = proc.stdout.getReader();
  let text = '';

  while (!text.includes('READY')) text += new TextDecoder().decode((await reader.read()).value);

  proc.kill('SIGINT');
  await Bun.sleep(100);
  proc.kill('SIGINT'); // the terminal's Ctrl-C plus a forwarded one, or an impatient user

  for (;;) {
    const { value, done } = await reader.read();

    if (done) break;

    text += new TextDecoder().decode(value);
  }

  expect([await proc.exited, proc.signalCode]).toEqual([0, null]);
  expect(text).toContain('SHUTDOWN DONE SIGINT');
}, 15_000);

test('enableShutdownHooks: a signal well after the first forces the exit of a hung shutdown', async () => {
  const proc = Bun.spawn([process.execPath, `${import.meta.dir}/fixtures/shutdown-twice.ts`], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, HANG: '1' },
  });
  const reader = proc.stdout.getReader();
  let text = '';

  while (!text.includes('READY')) text += new TextDecoder().decode((await reader.read()).value);

  proc.kill('SIGINT');
  await Bun.sleep(3000);
  expect(proc.exitCode).toBeNull(); // still waiting on the hung hook
  proc.kill('SIGINT');
  expect(await proc.exited).toBe(130);
  expect(await new Response(proc.stderr).text()).toContain('forced exit: shutdown still running');
}, 15_000);
