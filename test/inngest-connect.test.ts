import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, SHUTDOWN_SIGNAL, Test, type Application } from 'bunavel';
import { InngestFunction, InngestModule, InngestRegistry, eventType } from 'bunavel/inngest';
import { serveLocal } from './fixtures/listen';

// Connect mode without a gateway: a fake Inngest API whose /v0/connect/start fails, first in a
// way the SDK retries (503), then in a way it doesn't (a body that isn't protobuf).
const ping = eventType('connect/ping');
const starts: number[] = [];
let fatal = false;
const api = serveLocal({
  fetch(req) {
    if (new URL(req.url).pathname === '/v0/connect/start') {
      starts.push(Date.now());

      return fatal
        ? new Response(new Uint8Array([0xff, 0xff, 0xff, 0xff]))
        : new Response('unavailable', { status: 503 });
    }

    return Response.json({});
  },
});

afterAll(() => api.stop(true));

type Line = { level: string; msg: string; fields: unknown };

function recorder() {
  const lines: Line[] = [];

  const at =
    (level: string) =>
    (...args: unknown[]) => {
      const [first, second] = args;

      lines.push(
        typeof first === 'string'
          ? { level, msg: first, fields: undefined }
          : { level, msg: String(second), fields: first },
      );
    };

  return {
    lines,
    logger: { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') },
  };
}

class Jobs {
  @InngestFunction({ id: 'job', triggers: [ping] })
  run() {
    return 'ok';
  }
}

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();

  starts.length = 0;
  // `fatal` stays as a test left it: true ends the retry loops of apps already closed.
});

async function until(check: () => boolean, ms: number, what: string) {
  const deadline = Date.now() + ms;

  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);

    await Bun.sleep(25);
  }
}

function connectModule(
  options: Partial<Parameters<typeof InngestModule.forRoot>[0]>,
  logger = recorder().logger,
) {
  @Module({
    imports: [
      InngestModule.forRoot({
        id: 'connect-unit',
        isDev: true,
        baseUrl: api.url.href,
        logger,
        mode: 'connect',
        // In-thread, so the SDK's retry loop can't outlive the test in a worker thread.
        connect: { isolateExecution: false, ...options.connect },
        ...options,
      }),
    ],
    providers: [Jobs],
  })
  class ConnectModule {}

  return ConnectModule;
}

async function boot(root: Parameters<typeof Bunavel.create>[0]) {
  const app = await Bunavel.create(root);

  apps.push(app);

  return app;
}

describe('mode: connect', () => {
  test("nothing is mounted unless `path` is set; bootstrap doesn't wait for the connection", async () => {
    fatal = false;
    const { logger, lines } = recorder();
    const app = await boot(connectModule({}, logger));

    await app.init(); // resolves although the gateway is unreachable
    const registry = app.get(InngestRegistry);

    expect(registry.list().map((f) => f.opts.id)).toEqual(['job']);
    expect(registry.connectionState).toBe('CONNECTING');
    expect(registry.connection).toBeUndefined();
    expect((await app.handle('/api/inngest')).status).toBe(404);
    expect(lines[0]).toMatchObject({
      level: 'info',
      msg: 'Inngest Connect: connecting',
      fields: { appId: 'connect-unit', functions: 1 },
    });
    await until(() => starts.length > 0, 2000, 'the first connect attempt');
    fatal = true; // let the SDK's loop end once the app has closed
  });

  test('`path` mounts the HTTP handler as well', async () => {
    const app = await boot(connectModule({ path: '/api/inngest' }));

    await app.init();
    const res = await app.handle('/api/inngest');

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ function_count: 1 });
    fatal = true;
  });

  test('closing before the connection is active: connected() rejects, state is CLOSED', async () => {
    fatal = false;
    const { logger, lines } = recorder();
    const app = await boot(connectModule({}, logger));

    await app.init();
    const registry = app.get(InngestRegistry);
    const connected = registry.connected();

    await until(() => starts.length > 0, 2000, 'the first connect attempt');
    await app.close();
    apps.length = 0;
    await expect(connected).rejects.toThrow('The app closed before Inngest Connect was active');
    expect(registry.connectionState).toBe('CLOSED');
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        msg: expect.stringContaining('closing before the connection was active'),
      }),
    );
    // The SDK stopped retrying: its next attempt (due ~2 s after the first) never comes.
    const attempts = starts.length;

    await Bun.sleep(2500);
    expect(starts.length).toBe(attempts);
    expect(lines.filter((l) => l.level === 'error')).toEqual([]);
  }, 10_000);

  test("an error the SDK doesn't retry is logged and rejects connected()", async () => {
    fatal = true;
    const { logger, lines } = recorder();
    const app = await boot(connectModule({}, logger));

    await app.init();
    const registry = app.get(InngestRegistry);

    await expect(registry.connected()).rejects.toThrow();
    expect(registry.connectionState).toBe('CLOSED');
    expect(lines).toContainEqual(
      expect.objectContaining({ level: 'error', msg: 'Inngest Connect: failed to connect' }),
    );
  });

  test('bad options fail boot; connected() rejects outside connect mode', async () => {
    await expect(
      boot(connectModule({ connect: { shutdownTimeout: -1 } })).then((a) => a.init()),
    ).rejects.toThrow('connect.shutdownTimeout must be a number >= 0');

    @Module({
      imports: [InngestModule.forRoot({ id: 'x', isDev: true, connect: { instanceId: 'a' } })],
    })
    class ConnectWithoutMode {}
    await expect(boot(ConnectWithoutMode).then((a) => a.init())).rejects.toThrow(
      "`connect` options need mode: 'connect'",
    );

    @Module({
      imports: [InngestModule.forRoot({ id: 'x', isDev: true, mode: 'socket' as never })],
    })
    class BadMode {}
    await expect(boot(BadMode).then((a) => a.init())).rejects.toThrow(
      "mode must be 'serve' or 'connect'",
    );

    @Module({ imports: [InngestModule.forRoot({ id: 'x', isDev: true })] })
    class Serve {}
    const app = await boot(Serve);

    await app.init();
    await expect(app.get(InngestRegistry).connected()).rejects.toThrow("isn't in connect mode");
    expect(app.get(InngestRegistry).connectionState).toBeUndefined();
  });

  test('a shutdownTimeout past the timer limit (or Infinity) is accepted: no timer', async () => {
    fatal = true;

    for (const shutdownTimeout of [2 ** 31, Infinity]) {
      const app = await boot(connectModule({ connect: { shutdownTimeout } }));

      await app.init();
      await expect(app.get(InngestRegistry).connected()).rejects.toThrow();
    }
  });

  test('failOnError: a fatal first connect fails bootstrap; a missing signing key is one', async () => {
    fatal = true;
    const app = await boot(connectModule({ connect: { failOnError: true } }));

    await expect(app.init()).rejects.toThrow('Inngest Connect failed to connect');

    const before = process.env.INNGEST_SIGNING_KEY;

    delete process.env.INNGEST_SIGNING_KEY;

    try {
      const { logger, lines } = recorder();
      const cloud = await boot(connectModule({ isDev: false }, logger));

      await cloud.init(); // without failOnError: logged, and connected() rejects
      await expect(cloud.get(InngestRegistry).connected()).rejects.toThrow(
        'Signing key is required',
      );
      expect(lines).toContainEqual(
        expect.objectContaining({ level: 'error', msg: 'Inngest Connect: failed to connect' }),
      );
      const strict = await boot(connectModule({ isDev: false, connect: { failOnError: true } }));

      await expect(strict.init()).rejects.toThrow(
        'Inngest Connect failed to connect: Signing key is required',
      );
    } finally {
      if (before !== undefined) process.env.INNGEST_SIGNING_KEY = before;
    }
  });
});

describe('a failing connection leaves other threads alone', () => {
  test("the app's own worker and another app's connection survive a fatal failure and close", async () => {
    // A: worker-thread mode, failing for good, but only once released: its first attempt stays
    // pending while the other threads start.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const fatalApi = serveLocal({
      async fetch(req) {
        if (new URL(req.url).pathname !== '/v0/connect/start') return Response.json({});

        await released;

        return new Response(new Uint8Array([0xff, 0xff, 0xff, 0xff]));
      },
    });
    let mine: Worker | undefined;

    try {
      const { logger, lines } = recorder();

      @Module({
        imports: [
          InngestModule.forRoot({
            id: 'connect-a',
            isDev: true,
            baseUrl: fatalApi.url.href,
            logger,
            mode: 'connect',
          }),
        ],
        providers: [Jobs],
      })
      class A {}
      const a = await boot(A);

      await a.init();
      await Bun.sleep(200);

      // While A is pending: a worker thread of the app's own...
      mine = new Worker(`${import.meta.dir}/fixtures/echo-worker.ts`);
      let mineExited = false;

      mine.addEventListener('close', () => (mineExited = true));
      // ...and B, another app in worker-thread mode, retrying (its API answers 503).
      fatal = false;
      const b = await boot(connectModule({ id: 'connect-b', connect: { isolateExecution: true } }));

      await b.init();
      await until(() => starts.length > 0, 3000, "B's first connect attempt");

      release();
      await expect(a.get(InngestRegistry).connected()).rejects.toThrow();
      // No bundling hint: its runner did start.
      expect(lines.find((l) => l.msg.startsWith('Inngest Connect: failed'))?.msg).toBe(
        'Inngest Connect: failed to connect',
      );
      await a.close();
      await Bun.sleep(300);

      expect(mineExited).toBe(false);
      const worker = mine;
      const reply = await new Promise<unknown>((resolve) => {
        worker.addEventListener('message', (e) => resolve(e.data), { once: true });
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker, not a window
        worker.postMessage('ping');
      });

      expect(reply).toBe('echo ping');
      // B is still connecting: neither stopped nor failed by A's cleanup.
      expect(b.get(InngestRegistry).connectionState).toBe('CONNECTING');
      const attempts = starts.length;

      await until(() => starts.length > attempts, 5000, "B's next connect attempt");
      fatal = true;
    } finally {
      release();
      mine?.terminate();
      await fatalApi.stop(true);
    }
  }, 15_000);
});

describe('the process exits after app.close()', () => {
  const cases = [
    { name: 'still connecting (unreachable), same thread', fatal: '0', isolate: '0' },
    { name: 'still connecting (unreachable), worker thread', fatal: '0', isolate: '1' },
    { name: 'closed right after init, worker thread', fatal: '0', isolate: '1', wait: '0' },
    { name: 'fatal first connect, same thread', fatal: '1', isolate: '0' },
    { name: 'fatal first connect, worker thread', fatal: '1', isolate: '1' },
  ];

  for (const c of cases) {
    test(
      c.name,
      async () => {
        const { code, out } = await runExitFixture({
          CONNECT_EXIT_FATAL: c.fatal,
          CONNECT_EXIT_ISOLATE: c.isolate,
          CONNECT_EXIT_WAIT: c.wait ?? '300',
        });

        expect(out).toContain('closed');
        expect(code).toBe(0);
      },
      15_000,
    );
  }
});

describe('failOnError: closing while bootstrap waits for an unreachable Inngest', () => {
  for (const isolate of ['0', '1']) {
    const mode = isolate === '1' ? 'worker thread' : 'same thread';

    test(`app.close() ends the wait: init() rejects, close() returns (${mode})`, async () => {
      const { code, out } = await runExitFixture({
        CONNECT_EXIT_FAIL_ON_ERROR: '1',
        CONNECT_EXIT_ISOLATE: isolate,
      });

      expect(out).toContain(
        'init rejected: Inngest Connect failed to connect: The app closed before Inngest Connect was active',
      );
      expect(out).toContain('closed CLOSED');
      expect(code).toBe(0);
    }, 15_000);

    test(`SIGTERM with enableShutdownHooks() ends the wait and exits (${mode})`, async () => {
      const { code, out } = await runExitFixture({
        CONNECT_EXIT_FAIL_ON_ERROR: '1',
        CONNECT_EXIT_SIGTERM: '1',
        CONNECT_EXIT_ISOLATE: isolate,
      });

      expect(out).toContain('init rejected: Inngest Connect failed to connect');
      expect(code).toBe(0);
    }, 15_000);
  }
});

/** Run test/fixtures/inngest-connect-exit.ts; fails if it doesn't exit by itself within 8 s. */
async function runExitFixture(env: Record<string, string>) {
  const child = Bun.spawn(['bun', `${import.meta.dir}/fixtures/inngest-connect-exit.ts`], {
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timer = setTimeout(() => child.kill(), 8000);
  const code = await child.exited;

  clearTimeout(timer);
  const out = await new Response(child.stdout).text();

  expect(child.signalCode).toBeNull(); // not killed by the timer

  return { code, out };
}

describe('in a testing module', () => {
  test('close() aborts SHUTDOWN_SIGNAL, and a connect-mode app boots and closes', async () => {
    fatal = false;
    const app = await Test.createTestingModule(connectModule({})).compile();
    const signal = app.get(SHUTDOWN_SIGNAL);

    expect(signal.aborted).toBe(false);
    await app.init();
    const registry = app.get(InngestRegistry);

    expect(registry.connectionState).toBe('CONNECTING');
    await until(() => starts.length > 0, 2000, 'the first connect attempt');
    await app.close();
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBe('close');
    expect(registry.connectionState).toBe('CLOSED');
    fatal = true;
  });

  test('failOnError: closing the testing module during boot ends the wait', async () => {
    fatal = false;
    const app = await Test.createTestingModule(
      connectModule({ connect: { failOnError: true } }),
    ).compile();
    const init = app.init();

    await until(() => starts.length > 0, 2000, 'the first connect attempt');
    await app.close();
    await expect(init).rejects.toThrow('The app closed before Inngest Connect was active');
    fatal = true;
  });
});
