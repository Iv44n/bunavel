import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Test, request, type TestResponse, type TestingModule } from 'bunavel/testing';
import { AppModule, type AppOptions } from '../src/app.module';
import type { ExportRun } from '../src/exports/interfaces/export-run.interface';

type Status = { instance: string; leader: boolean; digestsSent: number };

/** A test request is sent when awaited; this sends it now and returns its response later. */
const startNow = (req: PromiseLike<TestResponse>) => Promise.resolve(req);

async function eventually(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;

    await Bun.sleep(50);
  }

  throw new Error('timed out');
}

/**
 * Two instances of the app sharing one lock store, booted in this process. The same tests run on
 * the memory, Postgres and Redis stores.
 */
export function locksSuite(options: (instanceId: string) => AppOptions, cleanup?: () => unknown) {
  let a: TestingModule;
  let b: TestingModule;

  const boot = async (id: string) => {
    const app = await Test.createTestingModule({
      imports: [AppModule.forRoot(options(id))],
    }).compile();

    await app.init();

    return app;
  };

  const status = (app: TestingModule) => request(app).get('/status').json<Status>();

  beforeAll(async () => {
    a = await boot('a');
    b = await boot('b');
  });

  afterAll(async () => {
    await a?.close();
    await b?.close();
    await cleanup?.();
  });

  test('the export runs on the instance that owns it; the other skips', async () => {
    const run = await request(a).post('/exports').expect(200).json<ExportRun>();

    expect(run.instance).toBe('a');
    await request(b).post('/exports').expect(202, { skipped: true });
    // Ownership is sticky: the owner runs every later call too, each with a higher token.
    const next = await request(a).post('/exports').expect(200).json<ExportRun>();

    expect(next.instance).toBe('a');
    expect(next.fencingToken).toBeGreaterThan(run.fencingToken);
  });

  test('a call made while a run is still going is skipped', async () => {
    const first = startNow(request(a).post('/exports'));

    await Bun.sleep(20);
    await request(a).post('/exports').expect(202, { skipped: true });
    expect((await first).status).toBe(200);
  });

  test('one rebuild of a report at a time, across instances', async () => {
    const first = startNow(request(a).post('/reports/sales/rebuild'));

    await Bun.sleep(20);
    await request(b)
      .post('/reports/sales/rebuild')
      .expect(409, { statusCode: 409, message: 'Report sales is already being rebuilt' });

    const done = (await first).body as { fencingToken: number };

    // Released: the next rebuild gets a higher fencing token.
    const again = await request(b)
      .post('/reports/sales/rebuild')
      .expect(200)
      .json<{ instance: string; fencingToken: number }>();

    expect(again.instance).toBe('b');
    expect(again.fencingToken).toBeGreaterThan(done.fencingToken);
  });

  test('one instance leads; when it closes, the other takes over', async () => {
    await eventually(async () => (await status(a)).leader || (await status(b)).leader);

    const [sa, sb] = [await status(a), await status(b)];

    expect(sa.leader).not.toBe(sb.leader);

    const [leader, standby] = sa.leader ? [a, b] : [b, a];

    await leader.close();
    // The standby retries every ttl / 3 (1 s here).
    await eventually(async () => (await status(standby)).leader);
  });
}
