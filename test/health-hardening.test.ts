import { afterEach, describe, expect, test } from 'bun:test';
import { S3Client } from 'bun';
import { createServer, type Server as NetServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import {
  Bunavel,
  Module,
  SHUTDOWN_SIGNAL,
  inject,
  type Application,
  type BeforeShutdown,
} from 'bunavel';
import {
  HealthCheckService,
  HealthModule,
  custom,
  httpCheck,
  queueCheck,
  s3Check,
  type HealthCheckResult,
  type HealthModuleOptions,
} from 'bunavel/health';
import { QueueRegistry } from 'bunavel/queue';
import { Test } from 'bunavel/testing';
import { MemoryDisk, StorageModule } from 'bunavel/storage';
import { listenLocal, serveLocal } from './fixtures/listen';

const quiet = { warn() {}, log() {} };
const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

async function boot(options: HealthModuleOptions = {}, imports: unknown[] = []) {
  @Module({
    imports: [...(imports as never[]), HealthModule.forRoot({ logger: quiet, ...options })],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return app;
}

/** A TCP server that accepts connections and never answers. */
async function blackHole(): Promise<{
  port: number;
  open: () => number;
  total: () => number;
  close: () => Promise<void>;
}> {
  const sockets = new Set<Socket>();
  let total = 0;
  const server: NetServer = createServer((socket) => {
    total++;
    sockets.add(socket);
    socket.on('data', () => {});
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    port: (server.address() as AddressInfo).port,
    open: () => sockets.size,
    total: () => total,
    close: async () => {
      for (const s of sockets) s.destroy();

      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('single flight', () => {
  test('an S3 endpoint that never answers holds one socket, and other fetches still work', async () => {
    const hole = await blackHole();
    const ok = serveLocal({ fetch: () => new Response('fine') });

    try {
      const client = new S3Client({
        accessKeyId: 'a',
        secretAccessKey: 'b',
        bucket: 'bk',
        endpoint: `http://127.0.0.1:${hole.port}`,
      });
      const indicator = s3Check({ client, timeout: 300 });
      const app = await boot({ cacheTtl: 0, checks: [indicator] });
      const health = app.get(HealthCheckService);

      // 100 at once join one run.
      const first = await Promise.all(Array.from({ length: 100 }, () => health.check([indicator])));

      for (const r of first)
        expect(r.error.s3).toEqual({ status: 'down', message: 'timed out after 300ms' });

      // Later probes, through the endpoint and check(), don't start another request.
      for (let round = 0; round < 3; round++) {
        const start = performance.now();
        const results = await Promise.all([
          ...Array.from({ length: 100 }, () => health.check([indicator])),
          ...Array.from({ length: 100 }, () => health.readiness()),
        ]);

        expect(performance.now() - start).toBeLessThan(150); // at once, not after the 300 ms timeout

        for (const r of results)
          expect(r.error.s3).toEqual({ status: 'down', message: 'previous check still pending' });
      }

      await Bun.sleep(50);
      expect(hole.total()).toBe(1);
      expect(hole.open()).toBe(1);

      // An unrelated outbound fetch isn't starved.
      const start = performance.now();

      expect(await (await fetch(ok.url)).text()).toBe('fine');
      expect(performance.now() - start).toBeLessThan(1000);

      // Once the stuck request ends, the next probe runs again (and fails for real).
      await hole.close();

      for (let i = 0; i < 50; i++) {
        const r = await health.check([indicator]);

        if (r.error.s3?.message !== 'previous check still pending') break;

        await Bun.sleep(20);
      }

      const after = await health.check([indicator]);

      expect(after.error.s3?.message).not.toBe('previous check still pending');
    } finally {
      ok.stop(true);
      await hole.close().catch(() => {});
    }
  });

  test('a slow but healthy check is shared, not reported as stuck', async () => {
    let runs = 0;
    const slow = custom('slow', async () => {
      runs++;
      await Bun.sleep(40);
    });
    const app = await boot({ timeout: 500 });
    const health = app.get(HealthCheckService);
    const results = await Promise.all(Array.from({ length: 5 }, () => health.check([slow])));

    expect(runs).toBe(1);

    for (const r of results) expect(r.info.slow).toEqual({ status: 'up' });

    await health.check([slow]);
    expect(runs).toBe(2); // settled: the next check runs again
  });
});

describe('stuck runs expire', () => {
  test('after staleAfter one fresh run starts, so recovery shows while the stuck run lives', async () => {
    let runs = 0;
    const flaky = custom('flaky', () => {
      runs++;

      return runs === 1 ? new Promise<void>(() => {}) : undefined; // the first run never settles
    });
    const app = await boot({ timeout: 40, staleAfter: 150 });
    const health = app.get(HealthCheckService);

    expect((await health.check([flaky])).error.flaky?.message).toBe('timed out after 40ms');
    expect((await health.check([flaky])).error.flaky?.message).toBe('previous check still pending');
    expect(runs).toBe(1);
    await Bun.sleep(160);
    expect((await health.check([flaky])).info.flaky).toEqual({ status: 'up' });
    expect(runs).toBe(2);
  });

  test('the default staleAfter is 5 × the timeout', async () => {
    let runs = 0;
    const stuck = custom('stuck', () => {
      runs++;

      return new Promise<void>(() => {});
    });
    const app = await boot({ timeout: 20 });
    const health = app.get(HealthCheckService);

    await health.check([stuck]);
    await Bun.sleep(60); // 3 × timeout: still blocked
    await health.check([stuck]);
    expect(runs).toBe(1);
    await Bun.sleep(60); // past 5 × timeout
    await health.check([stuck]);
    expect(runs).toBe(2);
  });

  test('while runs stay stuck, fresh runs back off: staleAfter, 2×, 4×, then 8× at most', async () => {
    const starts: number[] = [];
    const stuck = custom('stuck', () => {
      starts.push(performance.now());

      return new Promise<void>(() => {});
    });
    const app = await boot({ timeout: 10, staleAfter: 30 });
    const health = app.get(HealthCheckService);
    const until = performance.now() + 760;

    while (performance.now() < until) {
      await health.check([stuck]);
      await Bun.sleep(3);
    }

    const gaps = starts.slice(1).map((t, i) => t - starts[i]!);

    expect(gaps.length).toBeGreaterThanOrEqual(5);
    [30, 60, 120, 240, 240].forEach((wait, i) => {
      expect(gaps[i]!).toBeGreaterThanOrEqual(wait);
      expect(gaps[i]!).toBeLessThan(wait + 30);
    });
    expect(() => HealthModule.forRoot({ staleAfter: 0 })).toThrow('staleAfter');
  });

  test('recovery after a long outage shows within one backoff step, and stays shown', async () => {
    let down = true;
    let runs = 0;
    const dep = custom('dep', () => {
      runs++;

      return down ? new Promise<void>(() => {}) : undefined; // stuck for good while down
    });
    const app = await boot({ timeout: 10, staleAfter: 10 });
    const health = app.get(HealthCheckService);
    const outageEnds = performance.now() + 400;

    while (performance.now() < outageEnds) {
      await health.check([dep]);
      await Bun.sleep(3);
    }

    const stuckRuns = runs;

    expect(stuckRuns).toBeGreaterThan(3); // more than the old hard cap, none settled
    down = false;
    const recovered = performance.now();
    let result = await health.check([dep]);

    while (result.status !== 'ok' && performance.now() - recovered < 500) {
      await Bun.sleep(3);
      result = await health.check([dep]);
    }

    expect(result.info.dep).toEqual({ status: 'up' });
    expect(performance.now() - recovered).toBeLessThan(80 + 40); // 8 × staleAfter, plus slack

    // The stuck runs are still pending, but no longer hold back new ones.
    for (let i = 0; i < 5; i++) expect((await health.check([dep])).status).toBe('ok');

    expect(runs).toBe(stuckRuns + 6);
  });

  test('sockets stay bounded: at most 16 runs per indicator are ever pending', async () => {
    let runs = 0;
    const stuck = custom('stuck', () => {
      runs++;

      return new Promise<void>(() => {});
    });
    const app = await boot({ timeout: 2, staleAfter: 2 });
    const health = app.get(HealthCheckService);
    const until = performance.now() + 700; // the 16th run starts after ~210 ms

    while (performance.now() < until) {
      await Promise.all([health.check([stuck]), health.check([stuck])]);
      await Bun.sleep(1);
    }

    expect(runs).toBe(16);
    expect((await health.check([stuck])).error.stuck?.message).toBe('previous check still pending');
  });
});

describe('readiness cacheTtl', () => {
  test('default 1000 ms: results are reused and concurrent requests share a run', async () => {
    let runs = 0;
    const app = await boot({
      checks: [custom('db', async () => void (runs++, await Bun.sleep(10)))],
    });
    const many = await Promise.all(Array.from({ length: 10 }, () => app.handle('/health/ready')));

    for (const r of many) expect(r.status).toBe(200);

    expect(runs).toBe(1);
    await app.handle('/health/ready');
    expect(runs).toBe(1);
  });

  test('a short ttl expires; 0 still coalesces concurrent requests', async () => {
    let runs = 0;
    const check = custom('db', async () => void (runs++, await Bun.sleep(10)));
    const app = await boot({ cacheTtl: 30, checks: [check] });

    await app.handle('/health/ready');
    await Bun.sleep(40);
    await app.handle('/health/ready');
    expect(runs).toBe(2);

    let runs0 = 0;
    const app0 = await boot({
      cacheTtl: 0,
      checks: [custom('db0', async () => void (runs0++, await Bun.sleep(10)))],
    });

    await Promise.all(Array.from({ length: 5 }, () => app0.handle('/health/ready')));
    expect(runs0).toBe(1);
    await app0.handle('/health/ready');
    expect(runs0).toBe(2);
    expect(() => HealthModule.forRoot({ cacheTtl: -1 })).toThrow('cacheTtl');
  });

  test('shutdown is never served from the cache', async () => {
    const app = await boot({ checks: [custom('db', () => true)] });

    expect((await app.handle('/health/ready')).status).toBe(200);
    const closing = app.close();

    expect((await app.get(HealthCheckService).readiness()).status).toBe('shutting_down');
    await closing;
  });
});

describe('shutdown order', () => {
  for (const variant of ['health imported first', 'health imported last'] as const) {
    test(`readiness flips and shutdownDelay runs before any onModuleDestroy (${variant})`, async () => {
      const log: string[] = [];
      let dbOpen = true;

      class Db {
        onModuleDestroy() {
          dbOpen = false;
          log.push('Db.onModuleDestroy');
        }
      }
      class Notified implements BeforeShutdown {
        beforeShutdown(signal?: string) {
          log.push(`Notified.beforeShutdown(${signal})`);
        }
      }
      const health = HealthModule.forRoot({
        logger: quiet,
        shutdownDelay: 250,
        checks: [custom('db', () => dbOpen)],
      });

      @Module({
        imports: variant === 'health imported first' ? [health] : [],
        providers: [Db, Notified],
      })
      class Feature {}
      @Module({ imports: variant === 'health imported first' ? [Feature] : [Feature, health] })
      class App {}
      const app = await Bunavel.create(App);
      const server = await listenLocal(app);
      const closing = app.close('SIGTERM');

      await Bun.sleep(80);
      const res = await fetch(new URL('/health/ready', server.url));

      expect(res.status).toBe(503);
      expect(((await res.json()) as HealthCheckResult).status).toBe('shutting_down');
      expect(dbOpen).toBe(true); // still serving, nothing closed yet
      expect(log).toEqual(['Notified.beforeShutdown(SIGTERM)']);
      await closing;
      expect(log).toEqual(['Notified.beforeShutdown(SIGTERM)', 'Db.onModuleDestroy']);
    });
  }

  test('SHUTDOWN_SIGNAL aborts at the start of close(), before any hook, with the signal as reason', async () => {
    const seen: string[] = [];

    class Watcher {
      readonly signal = inject(SHUTDOWN_SIGNAL);
      beforeShutdown() {
        seen.push(`beforeShutdown aborted=${this.signal.aborted}`);
      }
    }
    @Module({ providers: [Watcher] })
    class M {}
    const app = await Bunavel.create(M);
    const signal = app.get(Watcher).signal;

    expect(signal.aborted).toBe(false);
    const closing = app.close('SIGTERM');

    expect(signal.aborted).toBe(true); // synchronously
    expect(signal.reason).toBe('SIGTERM');
    await closing;
    expect(seen).toEqual(['beforeShutdown aborted=true']);

    const plain = await Bunavel.create(M);
    const closingPlain = plain.close();

    expect(plain.get(Watcher).signal.reason).toBe('close');
    await closingPlain;
  });

  test('a TestingModule runs beforeShutdown on close(), and HealthModule flips', async () => {
    const log: string[] = [];

    class Hooks {
      beforeShutdown() {
        log.push('beforeShutdown');
      }
      onModuleDestroy() {
        log.push('onModuleDestroy');
      }
    }
    @Module({
      imports: [HealthModule.forRoot({ logger: quiet, checks: [custom('a', () => true)] })],
      providers: [Hooks],
    })
    class M {}
    const app = await Test.createTestingModule(M).compile();
    const health = app.get(HealthCheckService);

    expect((await health.readiness()).status).toBe('ok');
    await app.close();
    expect(log).toEqual(['beforeShutdown', 'onModuleDestroy']);
    expect(health.isShuttingDown).toBe(true);
  });

  test('beforeShutdownTimeout bounds a hung beforeShutdown hook', async () => {
    const log: string[] = [];

    class Hanger {
      beforeShutdown() {
        return new Promise(() => {});
      }
    }
    class Thrower {
      beforeShutdown() {
        throw new Error('boom');
      }
    }
    class Db {
      onModuleDestroy() {
        log.push('Db.onModuleDestroy');
      }
    }
    @Module({ providers: [Hanger, Thrower, Db] })
    class M {}
    const app = await Bunavel.create(M);

    app.beforeShutdownTimeout = 100;
    const errors: string[] = [];
    const original = console.error;

    console.error = (...args: unknown[]) => void errors.push(String(args[0]));

    try {
      const start = performance.now();

      await app.close();
      expect(performance.now() - start).toBeLessThan(1000);
    } finally {
      console.error = original;
    }

    expect(log).toEqual(['Db.onModuleDestroy']);
    expect(errors.some((e) => e.includes('beforeShutdown failed in Thrower'))).toBe(true);
    expect(errors.some((e) => e.includes('still running after 100ms'))).toBe(true);
  });

  test('beforeShutdown hooks run concurrently: a slow one does not delay the others', async () => {
    const at: Record<string, number> = {};
    const t0 = performance.now();

    class Slow {
      async beforeShutdown() {
        await Bun.sleep(150);
        at.slow = performance.now() - t0;
      }
    }
    class Fast {
      beforeShutdown() {
        at.fast = performance.now() - t0;
      }
    }
    class Destroy {
      onModuleDestroy() {
        at.destroy = performance.now() - t0;
      }
    }
    @Module({ providers: [Slow, Fast, Destroy] })
    class M {}
    const app = await Bunavel.create(M);

    await app.init();
    await app.close();
    expect(at.fast!).toBeLessThan(50);
    expect(at.destroy!).toBeGreaterThanOrEqual(at.slow!);
  });
});

describe('queueCheck details', () => {
  /** A stand-in for QueueRegistry: what queueCheck reads of it. */
  function fakeRegistry(parts: {
    queues: Record<string, () => Promise<boolean>>;
    workers?: Record<
      string,
      { paused?: boolean; running?: boolean; ping?: () => Promise<boolean> }
    >;
  }) {
    return {
      queues: () => Object.entries(parts.queues).map(([name, isPaused]) => ({ name, isPaused })),
      getQueue(name: string) {
        return this.queues().find((q) => q.name === name);
      },
      getWorker(name: string) {
        const w = parts.workers?.[name];

        if (!w) return undefined;

        return {
          isPaused: () => w.paused ?? false,
          isRunning: () => w.running ?? !w.paused,
          closing: undefined,
          getBackend: () => ({ hasQueueMetaField: w.ping ?? (async () => false) }),
        };
      },
    };
  }

  async function withRegistry(registry: object, timeout = 500) {
    @Module({
      providers: [{ provide: QueueRegistry, useValue: registry }],
      exports: [QueueRegistry],
    })
    class FakeQueues {}
    const app = await boot({ cacheTtl: 0, timeout, checks: [queueCheck()] }, [FakeQueues]);

    return app.get(HealthCheckService).readiness();
  }

  test('a paused worker is up with paused: true', async () => {
    const result = await withRegistry(
      fakeRegistry({
        queues: { audio: async () => false },
        workers: { audio: { paused: true, running: false } },
      }),
    );

    expect(result.status).toBe('ok');
    expect(result.info.queue).toEqual({
      status: 'up',
      queues: { audio: { status: 'up', paused: false } },
      workers: { audio: { status: 'up', paused: true } },
    });
  });

  test('a hanging part is reported down while the parts that answered keep their data', async () => {
    const start = performance.now();
    const result = await withRegistry(
      fakeRegistry({
        queues: { audio: async () => false, email: () => new Promise(() => {}) },
        workers: { audio: { ping: () => new Promise(() => {}) } },
      }),
      250,
    );

    expect(performance.now() - start).toBeLessThan(400);
    expect(result.error.queue).toEqual({
      status: 'down',
      message: '2 queue component(s) down',
      queues: {
        audio: { status: 'up', paused: false },
        email: { status: 'down', message: 'timed out after 200ms' },
      },
      workers: { audio: { status: 'down', message: 'timed out after 200ms' } },
    });
  });

  test('a hung part is not sent again by later checks', async () => {
    let calls = 0;
    const registry = fakeRegistry({
      queues: {
        email: () => {
          calls++;

          return new Promise(() => {});
        },
      },
    });

    @Module({
      providers: [{ provide: QueueRegistry, useValue: registry }],
      exports: [QueueRegistry],
    })
    class FakeQueues {}
    const app = await boot({ cacheTtl: 0, timeout: 100, checks: [queueCheck()] }, [FakeQueues]);
    const health = app.get(HealthCheckService);

    for (let i = 0; i < 5; i++) {
      const r = await health.readiness();

      expect((r.error.queue!.queues as Record<string, unknown>).email).toEqual({
        status: 'down',
        message: 'timed out after 80ms',
      });
    }

    expect(calls).toBe(1);
  });

  test('no registered queue is up', async () => {
    const result = await withRegistry(fakeRegistry({ queues: {} }));

    expect(result.info.queue).toEqual({ status: 'up', queues: {}, workers: {} });
  });
});

describe('provider lookup', () => {
  test('s3Check finds a non-global StorageModule imported by another module', async () => {
    const disk = new MemoryDisk();

    @Module({ imports: [StorageModule.forRoot({ global: false, disks: { default: disk } })] })
    class Files {}
    const app = await boot({ cacheTtl: 0, checks: [s3Check()] }, [Files]);

    expect((await app.get(HealthCheckService).readiness()).info.s3).toEqual({ status: 'up' });
  });
});

describe('redaction', () => {
  const cases: Array<[string, string]> = [
    ['Authorization: Bearer abc.def', 'Authorization: [redacted]'],
    ['authorization: Basic dXNlcjpwYXNzd29yZA==', 'authorization: [redacted]'],
    ['Proxy-Authorization: Basic dXNlcjpwYXNz', 'Proxy-Authorization: [redacted]'],
    ['Authorization: Token abc123, retrying', 'Authorization: [redacted]'],
    [
      'authorization: Digest username="bob", realm="api", response="6629fae4"',
      'authorization: [redacted]',
    ],
    ['{"Authorization":"Basic dXNlcjpwYXNz"}', '{"Authorization":[redacted]}'],
    ['sent Basic dXNlcjpwYXNz upstream', 'sent Basic [redacted] upstream'],
    ['header Token abc123def failed', 'header Token [redacted] failed'],
    ['ApiKey k3y-v4lue-123 rejected', 'ApiKey [redacted] rejected'],
    ['WWW-Authenticate: Digest realm="api", nonce="abc"', 'WWW-Authenticate: Digest [redacted]'],
    ['Cookie: theme=dark; session_id=abc; csrftoken=xyz', 'Cookie: [redacted]'],
    ['set-cookie: sid=abc; Path=/; HttpOnly', 'set-cookie: [redacted]'],
    ['dbpassword=hunter2', 'dbpassword=[redacted]'],
    ['MYSQL_ROOTPASSWORD: x', 'MYSQL_ROOTPASSWORD: [redacted]'],
    ['clientsecret=abc', 'clientsecret=[redacted]'],
    ['password = my secret phrase', 'password = [redacted]'],
    ['password=my secret phrase, retrying', 'password=[redacted], retrying'],
    ['password=hunter2 user=bob', 'password=[redacted] user=bob'],
    ['{"password":"a\\"b,c","user":"bob"}', '{"password":[redacted],"user":"bob"}'],
    ['connect postgres:hunter2@db failed', 'connect [redacted]@db failed'],
    ['user:secret@cache refused', '[redacted]@cache refused'],
    ['sent Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc', 'sent Bearer [redacted]'],
    ['token eyJhbGciOiJIUzI1NiJ9.e30.abc leaked', 'token [redacted] leaked'],
    ['client_secret=yyy', 'client_secret=[redacted]'],
    ['access_token: zzz', 'access_token: [redacted]'],
    ['secret_key=zzz', 'secret_key=[redacted]'],
    ['db_password=p4ss', 'db_password=[redacted]'],
    ['x-api-key: 12345', 'x-api-key: [redacted]'],
    ['{"password":"p4ss","token":"t0k"}', '{"password":[redacted],"token":[redacted]}'],
    ["{'apiKey': 'k'}", "{'apiKey': [redacted]}"],
    ['user=admin pass=xyz', 'user=admin pass=[redacted]'],
    ['AWSAccessKeyId=AKIA123 Signature=abcd', 'AWSAccessKeyId=[redacted] Signature=[redacted]'],
    [
      'Failed to connect to user:pw@db.internal:5432/app',
      'Failed to connect to [redacted]@db.internal:5432/app',
    ],
    ['DATABASE_URL=postgres://u:p@h/db', 'DATABASE_URL=[redacted url]'],
    ['jdbc:postgresql://h/db?user=a&password=b', 'jdbc:[redacted url]'],
    ['connect ECONNREFUSED 10.1.2.3:5432', 'connect ECONNREFUSED 10.1.2.3:5432'],
    [
      'duplicate key value violates unique constraint',
      'duplicate key value violates unique constraint',
    ],
    // A non-secret pair doesn't hide a secret pair in its value.
    ['auth check failed: password=hunter2', 'auth check failed: password=[redacted]'],
    ['session: expired', 'session: [redacted]'],
    // Not secrets: whole keys are matched, not substrings.
    [
      'NoSuchKey: The specified key does not exist.',
      'NoSuchKey: The specified key does not exist.',
    ],
    ['replication lag: 12s, keys: 4000, passes=3', 'replication lag: 12s, keys: 4000, passes=3'],
    ['monkey=3 bypass: true tokens: 5', 'monkey=3 bypass: true tokens: 5'],
    ['author=bob authority: root', 'author=bob authority: root'],
    ['compass=north passenger: 4 keyspace=main', 'compass=north passenger: 4 keyspace=main'],
    ['job 12:retry@worker-3 failed', 'job 12:retry@worker-3 failed'],
    ['ratio 3:4@peak', 'ratio 3:4@peak'],
    ['pool exhausted: active=10 idle=0', 'pool exhausted: active=10 idle=0'],
    ['at 2026-12-05T10:30:45Z', 'at 2026-12-05T10:30:45Z'],
    // Scheme words in prose, with nothing credential-shaped after them.
    ['Token expired', 'Token expired'],
    ['basic authentication failed', 'basic authentication failed'],
    ['digest mismatch on page 3', 'digest mismatch on page 3'],
    ['worker:busy@node failed', 'worker:busy@node failed'],
  ];

  test('messages lose every secret form', async () => {
    const app = await boot({ details: true });
    const checks = cases.map(([message], i) =>
      custom(`c${i}`, () => {
        throw new Error(message);
      }),
    );
    const result = await app.get(HealthCheckService).check(checks);

    cases.forEach(([, expected], i) => expect(result.error[`c${i}`]?.message).toBe(expected));
  });

  test('a 100 KB hostile message is redacted in milliseconds (no backtracking)', async () => {
    const app = await boot({ details: true });
    const health = app.get(HealthCheckService);
    const hostile = [
      'key-'.repeat(25_000),
      'a-'.repeat(50_000),
      'a:'.repeat(50_000),
      'ab:cd'.repeat(20_000),
      `eyJ${'a.'.repeat(50_000)}`,
      '"a"'.repeat(33_000),
      'password'.repeat(12_500),
      'x'.repeat(100_000),
      `password=${' k'.repeat(50_000)}`,
      `password="${'\\"'.repeat(50_000)}`,
      `cookie: ${'a=b; '.repeat(20_000)}`,
      'a:b@'.repeat(25_000),
      'Basic '.repeat(16_000),
      'Digest a='.repeat(11_000),
      'password=a '.repeat(9_000),
    ];

    for (const message of hostile) {
      const check = custom('hostile', () => {
        throw new Error(message);
      });
      const start = performance.now();
      const result = await health.check([check]);

      // Linear-time redaction takes ~1ms; a backtracking regex would take seconds. The bound
      // leaves room for a loaded machine without hiding that.
      expect(performance.now() - start).toBeLessThan(250);
      expect((result.error.hostile!.message as string).length).toBeLessThanOrEqual(301);
    }
  });

  test('httpCheck reports only the error code, never the host', async () => {
    const app = await boot({ details: true });
    const result = await app
      .get(HealthCheckService)
      .check([httpCheck('http://internal-svc.corp.invalid/health?token=abc', { timeout: 3000 })]);
    const entry = result.error.http!;

    expect(entry.status).toBe('down');
    expect(typeof entry.code).toBe('string');
    expect(entry.message).toBe(entry.code);
    expect(JSON.stringify(result)).not.toContain('corp.invalid');
  });

  test('details default to false when NODE_ENV=production', async () => {
    const previous = process.env.NODE_ENV;

    process.env.NODE_ENV = 'production';

    try {
      const app = await boot({ checks: [custom('db', () => ({ pool: 3 }))] });

      expect((await app.get(HealthCheckService).readiness()).details).toEqual({
        db: { status: 'up' },
      });
      const explicit = await boot({ details: true, checks: [custom('db2', () => ({ pool: 3 }))] });

      expect((await explicit.get(HealthCheckService).readiness()).details).toEqual({
        db2: { status: 'up', pool: 3 },
      });
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});
