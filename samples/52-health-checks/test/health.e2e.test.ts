import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

const PG_URL = process.env.TEST_PG_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;

if (!PG_URL || !REDIS_URL)
  console.warn('Skipping the healthy-dependency tests: TEST_PG_URL or TEST_REDIS_URL is not set');

const saved = {
  DATABASE_URL: process.env.DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL,
  SHUTDOWN_DELAY_MS: process.env.SHUTDOWN_DELAY_MS,
};
let app: TestingModule | undefined;

/** A fresh app per test: readiness results are cached for a second. */
async function boot(databaseUrl: string, redisUrl: string, shutdownDelayMs = 0) {
  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = redisUrl;
  process.env.SHUTDOWN_DELAY_MS = String(shutdownDelayMs);
  app = await Test.createTestingModule(AppModule.forRoot()).compile();

  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// Nothing listens on port 1, so these run anywhere.
describe('with the database and Redis unreachable', () => {
  const boot_ = () => boot('postgres://bunavel@127.0.0.1:1/bunavel', 'redis://127.0.0.1:1');

  test('liveness checks no dependency and stays 200', async () => {
    const ready = await boot_();

    await request(ready).get('/health/live').expect(200, {
      status: 'ok',
      info: {},
      error: {},
      details: {},
    });
  });

  test('readiness answers 503 and names what is down', async () => {
    const ready = await boot_();
    const res = await request(ready)
      .get('/health/ready')
      .expect(503)
      .expect('cache-control', 'no-store')
      .json<{ status: string; info: object; error: Record<string, { status: string }> }>();

    expect(res.status).toBe('error');
    expect(res.info).toEqual({ maintenance: { status: 'up', enabled: false } });
    expect(Object.keys(res.error).sort()).toEqual(['cache', 'database']);
    expect(res.error.database?.status).toBe('down');
  });

  test('a custom endpoint runs its own checks', async () => {
    const ready = await boot_();
    // 200 or 503 depends on this host's memory and disk, so only the shape is checked.
    const res = await request(ready)
      .get('/status')
      .json<{ details: Record<string, { status: string; seconds?: number }> }>();

    expect(Object.keys(res.details)).toEqual(['memory', 'disk', 'uptime']);
    expect(res.details.uptime).toEqual({ status: 'up', seconds: expect.any(Number) });
  });

  test('during shutdown readiness answers shutting_down at once, liveness stays 200', async () => {
    const ready = await boot('postgres://bunavel@127.0.0.1:1/bunavel', 'redis://127.0.0.1:1', 500);
    // A real port: in-process handle() refuses requests once close() has started.
    const server = await ready.listen(0);
    const closing = ready.close(); // keeps serving for shutdownDelay (500ms)

    await Bun.sleep(50);

    const readiness = await fetch(new URL('/health/ready', server.url));

    expect(readiness.status).toBe(503);
    expect(await readiness.json()).toEqual({
      status: 'shutting_down',
      info: {},
      error: {},
      details: {},
    });
    expect((await fetch(new URL('/health/live', server.url))).status).toBe(200);
    await closing;
    app = undefined;
  });
});

describe.skipIf(!PG_URL || !REDIS_URL)('with Postgres and Redis up', () => {
  const boot_ = () => boot(PG_URL!, REDIS_URL!);

  test('readiness answers 200 with every check up', async () => {
    const ready = await boot_();

    await request(ready)
      .get('/health/ready')
      .expect(200, {
        status: 'ok',
        info: {
          database: { status: 'up' },
          cache: { status: 'up' },
          maintenance: { status: 'up', enabled: false },
        },
        error: {},
        details: {
          database: { status: 'up' },
          cache: { status: 'up' },
          maintenance: { status: 'up', enabled: false },
        },
      });
  });

  test('maintenance takes the instance out of rotation, liveness stays up', async () => {
    const ready = await boot_();

    await request(ready).put('/maintenance').send({ enabled: true }).expect(200, { enabled: true });

    const res = await request(ready)
      .get('/health/ready')
      .expect(503)
      .json<{ error: Record<string, unknown> }>();

    expect(res.error).toEqual({
      maintenance: {
        status: 'down',
        message: 'instance is in maintenance',
        since: expect.any(String),
      },
    });
    await request(ready).get('/health/live').expect(200);
  });
});
