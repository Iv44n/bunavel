import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient, S3Client, SQL } from 'bun';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import {
  HealthCheckService,
  HealthModule,
  queueCheck,
  redisCheck,
  s3Check,
  sqlCheck,
  type HealthCheck,
  type HealthCheckResult,
} from 'bunavel/health';
import { Process, Processor, QueueModule, QueueRegistry, type Job } from 'bunavel/queue';
import { RedisModule } from 'bunavel/redis';
import { SqlModule } from 'bunavel/sql';
import { StorageModule } from 'bunavel/storage';

/*
 * Each indicator against a real service runs only when its env var is set:
 *
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5432/test
 *   TEST_REDIS_URL=redis://127.0.0.1:6379
 *   TEST_S3_ENDPOINT=http://127.0.0.1:9000 TEST_S3_BUCKET=bunavel-test \
 *   TEST_S3_ACCESS_KEY_ID=minioadmin TEST_S3_SECRET_ACCESS_KEY=minioadmin
 *
 * The "service down" cases point at a port nothing listens on, so they always run.
 */
const PG_URL = process.env.TEST_PG_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT;

if (process.env.TEST_REQUIRE_SERVICES && (!PG_URL || !REDIS_URL || !S3_ENDPOINT))
  throw new Error(
    'TEST_PG_URL, TEST_REDIS_URL and TEST_S3_ENDPOINT are required when TEST_REQUIRE_SERVICES is set',
  );

const s3Options = {
  endpoint: S3_ENDPOINT,
  bucket: process.env.TEST_S3_BUCKET ?? 'bunavel-test',
  accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID,
  secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY,
  region: process.env.TEST_S3_REGION ?? 'us-east-1',
};

const quiet = { warn() {}, log() {} };
const SECRET = 'hunter2-secret';

/** Some emulators (ministack in CI) accept any secret: check bad credentials only where refused. */
const checksSignatures = S3_ENDPOINT
  ? await new S3Client({ ...s3Options, secretAccessKey: SECRET }).list({ maxKeys: 1 }).then(
      () => false,
      (error: { code?: string }) => error?.code === 'SignatureDoesNotMatch',
    )
  : false;

/** A local port with nothing listening on it. */
function closedPort(): number {
  // Free on 127.0.0.1 itself, where the URLs below point: a default bind is '*' and could be
  // given a port another app holds on 127.0.0.1.
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = server.port!;

  server.stop(true);

  return port;
}

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

async function boot(imports: unknown[], checks: HealthCheck[], providers: Class[] = []) {
  @Module({
    imports: [
      ...(imports as never[]),
      HealthModule.forRoot({ logger: quiet, cacheTtl: 0, details: true, checks }),
    ],
    providers,
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  await app.init();

  return app;
}

async function ready(app: Application): Promise<{ status: number; body: HealthCheckResult }> {
  const res = await app.handle('/health/ready');

  return { status: res.status, body: (await res.json()) as HealthCheckResult };
}

describe('indicators with their module missing', () => {
  test('report what is not registered', async () => {
    const app = await boot(
      [],
      [sqlCheck(), redisCheck({ connection: 'cache' }), s3Check(), queueCheck()],
    );
    const { status, body } = await ready(app);

    expect(status).toBe(503);
    expect(body.error).toEqual({
      sql: { status: 'down', message: 'SqlModule connection "default" is not registered' },
      'redis:cache': {
        status: 'down',
        message: 'RedisModule connection "cache" is not registered',
      },
      s3: { status: 'down', message: 'StorageModule is not registered' },
      queue: { status: 'down', message: 'QueueModule is not registered' },
    });
  });
});

describe('services down (always runs)', () => {
  test('sqlCheck: connection refused, no password in the response', async () => {
    const url = `postgres://postgres:${SECRET}@127.0.0.1:${closedPort()}/db`;
    const app = await boot(
      [SqlModule.forRoot({ url, verifyConnection: false, connectionTimeout: 1 })],
      [sqlCheck({ timeout: 3000 })],
    );
    const { status, body } = await ready(app);

    expect(status).toBe(503);
    expect(body.error.sql).toMatchObject({
      status: 'down',
      code: 'ERR_POSTGRES_CONNECTION_REFUSED',
    });
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  test('redisCheck: unreachable server is down at the timeout', async () => {
    const url = `redis://:${SECRET}@127.0.0.1:${closedPort()}`;
    const app = await boot(
      [RedisModule.forRoot({ url, verifyConnection: false })],
      [redisCheck({ timeout: 200 })],
    );
    const start = performance.now();
    const { status, body } = await ready(app);

    expect(performance.now() - start).toBeLessThan(1000);
    expect(status).toBe(503);
    expect(body.error.redis?.status).toBe('down');
    expect(body.error.redis?.message).toMatch(/timed out after 200ms|ERR_REDIS|connect/i);
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  test('s3Check: endpoint refused, no credentials in the response', async () => {
    const app = await boot(
      [
        StorageModule.forRoot({
          endpoint: `http://127.0.0.1:${closedPort()}`,
          bucket: 'b',
          accessKeyId: 'AKIDEXAMPLE',
          secretAccessKey: SECRET,
          region: 'us-east-1',
        }),
      ],
      [s3Check({ timeout: 3000 })],
    );
    const { status, body } = await ready(app);

    expect(status).toBe(503);
    expect(body.error.s3).toMatchObject({ status: 'down', code: 'ConnectionRefused' });
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(JSON.stringify(body)).not.toContain('AKIDEXAMPLE');
  });
});

describe.skipIf(!PG_URL)('sqlCheck against Postgres', () => {
  test('up on the default and a named connection', async () => {
    const app = await boot(
      [SqlModule.forRoot(PG_URL!), SqlModule.forRoot({ name: 'replica', url: PG_URL! })],
      [sqlCheck(), sqlCheck({ connection: 'replica' })],
    );
    const { status, body } = await ready(app);

    expect(status).toBe(200);
    expect(body.info).toEqual({ sql: { status: 'up' }, 'sql:replica': { status: 'up' } });
  });

  test('a query stuck behind a busy pool is cancelled at the timeout', async () => {
    const app = await boot([SqlModule.forRoot({ url: PG_URL!, max: 1 })], []);
    const sql = app.get(SqlModule.token());
    const busy = sql`select pg_sleep(0.6)`.execute(); // queries are lazy: start it now

    await Bun.sleep(50);
    const start = performance.now();
    const result = await app.get(HealthCheckService).check([sqlCheck({ timeout: 150 })]);

    expect(performance.now() - start).toBeLessThan(800);
    expect(result.error.sql).toEqual({ status: 'down', message: 'timed out after 150ms' });
    await busy;
    // The cancelled check left the pool usable.
    expect((await app.get(HealthCheckService).check([sqlCheck()])).status).toBe('ok');
  });

  test('a client passed directly, and a database that stops answering', async () => {
    const client = new SQL(PG_URL!);
    const app = await boot([], [sqlCheck({ name: 'direct', client })]);

    expect((await ready(app)).status).toBe(200);
    await client.close();
    const { status, body } = await ready(app);

    expect(status).toBe(503);
    expect(body.error.direct).toMatchObject({
      status: 'down',
      code: 'ERR_POSTGRES_CONNECTION_CLOSED',
    });
  });
});

describe.skipIf(!REDIS_URL)('redisCheck against Redis', () => {
  test('up on the default and a named connection; down once the client is closed', async () => {
    const app = await boot(
      [RedisModule.forRoot(REDIS_URL!), RedisModule.forRoot({ name: 'cache', url: REDIS_URL! })],
      [redisCheck(), redisCheck({ connection: 'cache', name: 'cache' })],
    );
    const first = await ready(app);

    expect(first.status).toBe(200);
    expect(first.body.info).toEqual({ redis: { status: 'up' }, cache: { status: 'up' } });

    app.get(RedisModule.token('cache')).close();
    const after = await ready(app);

    expect(after.status).toBe(503);
    expect(after.body.info).toEqual({ redis: { status: 'up' } });
    expect(after.body.error.cache).toMatchObject({
      status: 'down',
      code: 'ERR_REDIS_CONNECTION_CLOSED',
    });
  });

  test('a client passed directly', async () => {
    const client = new RedisClient(REDIS_URL!);
    const app = await boot([], [redisCheck({ client })]);

    expect((await ready(app)).body.info.redis).toEqual({ status: 'up' });
    client.close();
  });
});

describe.skipIf(!S3_ENDPOINT)('s3Check against S3', () => {
  test('up on the default disk and a named disk; missing bucket and bad credentials are down', async () => {
    const app = await boot(
      [
        StorageModule.forRoot({
          ...s3Options,
          disks: {
            default: {},
            missing: { bucket: `nope-${crypto.randomUUID().slice(0, 8)}` },
            badkey: { secretAccessKey: SECRET },
          },
        }),
      ],
      [s3Check(), s3Check({ disk: 'missing' }), s3Check({ disk: 'badkey' })],
    );
    const { status, body } = await ready(app);

    expect(status).toBe(503);
    expect(body.info).toEqual(
      checksSignatures
        ? { s3: { status: 'up' } }
        : { s3: { status: 'up' }, 's3:badkey': { status: 'up' } },
    );
    expect(body.error['s3:missing']).toMatchObject({ status: 'down', code: 'NoSuchBucket' });

    if (checksSignatures)
      expect(body.error['s3:badkey']).toMatchObject({
        status: 'down',
        code: 'SignatureDoesNotMatch',
      });

    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  test('a Bun.S3Client passed directly', async () => {
    const app = await boot([], [s3Check({ client: new S3Client(s3Options) })]);

    expect((await ready(app)).body.info.s3).toEqual({ status: 'up' });
  });
});

describe.skipIf(!REDIS_URL)('queueCheck against Redis', () => {
  const prefixes: string[] = [];

  afterEach(async () => {
    for (const app of apps.splice(0)) await app.close();

    const redis = new RedisClient(REDIS_URL!);

    for (const p of prefixes.splice(0)) {
      const keys = (await redis.send('KEYS', [`${p}:*`])) as string[];

      if (keys.length > 0) await redis.send('DEL', keys);
    }

    redis.close();
  });

  const prefix = () => {
    const p = `health-test-${crypto.randomUUID().slice(0, 8)}`;

    prefixes.push(p);

    return p;
  };

  test('queues answer and workers run; a stopped worker is down', async () => {
    @Processor('audio')
    class AudioConsumer {
      @Process('transcode')
      transcode(_job: Job) {}
    }
    const app = await boot(
      [
        QueueModule.forRoot({ connection: REDIS_URL!, prefix: prefix() }),
        QueueModule.registerQueue({ name: 'audio' }, { name: 'email' }),
      ],
      [queueCheck(), queueCheck({ name: 'producer', queues: ['email'], workers: false })],
      [AudioConsumer],
    );
    const registry = app.get(QueueRegistry);

    await registry.getWorker('audio')!.waitUntilReady();
    const first = await ready(app);

    expect(first.status).toBe(200);
    expect(first.body.info).toEqual({
      queue: {
        status: 'up',
        queues: {
          audio: { status: 'up', paused: false },
          email: { status: 'up', paused: false },
        },
        workers: { audio: { status: 'up', paused: false } },
      },
      producer: { status: 'up', queues: { email: { status: 'up', paused: false } } },
    });

    await registry.getWorker('audio')!.close();
    const after = await ready(app);

    expect(after.status).toBe(503);
    expect(after.body.info.producer?.status).toBe('up');
    expect(after.body.error.queue).toMatchObject({
      status: 'down',
      message: '1 queue component(s) down',
      workers: { audio: { status: 'down', message: 'not running' } },
    });
  });

  test('an unknown queue name is down', async () => {
    const app = await boot(
      [QueueModule.forRoot({ connection: REDIS_URL!, prefix: prefix() })],
      [queueCheck({ queues: ['nope'] })],
    );

    expect((await ready(app)).body.error.queue).toEqual({
      status: 'down',
      message: 'queue "nope" is not registered',
    });
  });
});

describe('queueCheck with Redis down (always runs)', () => {
  test('the queue is reported down at the timeout', async () => {
    const app = await boot(
      [
        QueueModule.forRoot({
          connection: `redis://:${SECRET}@127.0.0.1:${closedPort()}`,
          verifyConnection: false,
          logger: { warn() {}, error() {} },
        }),
        QueueModule.registerQueue({ name: 'audio' }),
      ],
      [queueCheck({ timeout: 300 })],
    );
    const { status, body } = await ready(app);

    expect(status).toBe(503);
    expect(body.error.queue?.status).toBe('down');
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });
});
