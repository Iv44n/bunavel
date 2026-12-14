import { afterAll, expect, test } from 'bun:test';
import { memoryLockStore } from 'bunavel/locks';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { DIGEST_LEADER } from '../src/digest/digest.service';

type Status = { leader: boolean };

// A store on a clock the test moves, so a lease can expire without waiting for it.
let clock = Date.now();
const store = memoryLockStore({ now: () => clock });
const apps: TestingModule[] = [];

afterAll(async () => {
  for (const app of apps) await app.close();
});

test('a leader that died without handing over is replaced once its lease expires', async () => {
  // A leader that crashed: it holds the lease and will never renew or release it.
  expect(await store.acquire(DIGEST_LEADER, 'crashed-instance', 3_000)).toMatchObject({
    acquired: true,
  });

  for (const instanceId of ['a', 'b']) {
    const app = await Test.createTestingModule({
      imports: [AppModule.forRoot({ instanceId, store, exportEveryMs: 0 })],
    }).compile();

    await app.init();
    apps.push(app);
  }

  const leaders = async () => {
    const statuses = await Promise.all(
      apps.map((app) => request(app).get('/status').json<Status>()),
    );

    return statuses.filter((s) => s.leader).length;
  };

  // The standbys retry every ttl / 3 (1 s): while the dead lease is unexpired, nobody leads.
  await Bun.sleep(1_200);
  expect(await leaders()).toBe(0);

  clock += 3_000; // the dead lease expires

  for (let i = 0; i < 40 && (await leaders()) === 0; i++) await Bun.sleep(50);

  expect(await leaders()).toBe(1);
});
