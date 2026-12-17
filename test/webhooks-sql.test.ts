import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import { Outbox, OutboxModule, OutboxRelay } from 'bunavel/outbox';
import {
  SqlWebhookStore,
  WebhookDeliveries,
  WebhookEndpoints,
  WebhookMessageConflictError,
  WebhookSchemaError,
  WebhookWorker,
  Webhooks,
  WebhooksModule,
  migrationSql,
  type WebhooksModuleOptions,
} from 'bunavel/webhooks';
import { FakeWebhookReceiver } from 'bunavel/webhooks/testing';
import { quiet } from './fixtures/webhooks-app';

/*
 * Every store on a real database. SQLite runs in-process; the servers run when their URL is set:
 *   TEST_PG_URL=postgres://postgres:pw@127.0.0.1:5432/test
 *   TEST_MYSQL_URL=mysql://root:pw@127.0.0.1:3306/test
 */
const TARGETS = [
  ['SQLite', 'sqlite', ':memory:'],
  ['Postgres', 'postgres', process.env.TEST_PG_URL],
  ['MySQL', 'mysql', process.env.TEST_MYSQL_URL],
] as const;

for (const [label, , url] of TARGETS.slice(1))
  if (process.env.TEST_REQUIRE_SERVICES && !url)
    throw new Error(`the ${label} URL is required when TEST_REQUIRE_SERVICES is set`);

const run = Bun.randomUUIDv7().replaceAll('-', '').slice(-8);
let seq = 0;
const apps: Application[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});
afterAll(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

for (const [label, dialect, url] of TARGETS)
  describe.skipIf(!url)(`webhooks on ${label}`, () => {
    const shared = url === ':memory:' ? new SQL(':memory:') : undefined;

    const client = (): SQL => {
      if (shared) return shared;

      const sql = new SQL({ url: url!, max: 6 });

      cleanups.push(() => sql.close());

      return sql;
    };

    const names = () => {
      const n = `${run}_${++seq}`;
      const prefix = `wh${n}_`;
      const outbox = { table: `ob${n}`, inboxTable: `ib${n}` };

      cleanups.push(async () => {
        const admin = shared ?? new SQL({ url: url!, max: 1 });
        const q = dialect === 'mysql' ? '`' : '"';

        for (const t of ['attempts', 'deliveries', 'messages', 'endpoints', 'migrations'])
          await admin.unsafe(`drop table if exists ${q}${prefix}${t}${q}`);

        for (const t of [
          outbox.table,
          `${outbox.table}_keys`,
          outbox.inboxTable,
          `${outbox.table}_migrations`,
        ])
          await admin.unsafe(`drop table if exists ${q}${t}${q}`);

        if (!shared) await admin.close();
      });

      return { prefix, outbox };
    };

    const boot = async (
      n: ReturnType<typeof names>,
      options: WebhooksModuleOptions = {},
      sql = client(),
    ) => {
      const fake = new FakeWebhookReceiver();

      @Module({
        imports: [
          OutboxModule.forRoot({ sql, logger: quiet, relay: { enabled: false }, ...n.outbox }),
          WebhooksModule.forRoot({
            eventTypes: ['a', 'b'],
            store: { prefix: n.prefix },
            transport: fake,
            worker: { enabled: false },
            logger: quiet,
            ...options,
          }),
        ],
      })
      class AppModule {}
      const app = await Bunavel.create(AppModule);

      apps.push(app);
      await app.init();
      const outbox = app.get(Outbox);
      const webhooks = app.get(Webhooks);

      return {
        app,
        fake,
        sql,
        endpoints: app.get(WebhookEndpoints),
        deliveries: app.get(WebhookDeliveries),
        worker: app.get(WebhookWorker),
        dispatch: (type: string, data: unknown, tenant = 't') =>
          outbox.transaction((tx) => webhooks.dispatch(tx, { type, tenant, data })),
        rollback: () =>
          outbox
            .transaction(async (tx) => {
              await webhooks.dispatch(tx, { type: 'a', tenant: 't', data: {} });
              throw new Error('rollback');
            })
            .catch(() => {}),
        relay: () => app.get(OutboxRelay).runOnce(),
      };
    };

    const scope = { tenant: 't' };

    test('migrates at boot (on the outbox client); rollback sends nothing, commit delivers', async () => {
      const t = await boot(names());
      const { secret } = await t.endpoints.create(scope, {
        url: 'https://h.example.com/',
        eventTypes: ['*'],
      });

      await t.rollback();
      await t.relay();
      expect(await t.worker.runOnce()).toMatchObject({ claimed: 0 });
      const { id } = await t.dispatch('a', { n: 1 });

      await t.relay();
      expect(await t.worker.runOnce()).toMatchObject({ claimed: 1, delivered: 1 });
      expect(t.fake.sent.map((s) => [s.id, s.data, s.isSignedWith(secret)])).toEqual([
        [id, { n: 1 }, true],
      ]);
      expect(await t.deliveries.stats(scope)).toMatchObject({ pending: 0, succeeded: 1 });
    }, 30_000);

    test('retries with the attempt log, then a replay; stats and prune', async () => {
      const t = await boot(names(), { retry: { attempts: 2, backoff: { delay: 0 } } });

      await t.endpoints.create(scope, { url: 'https://h.example.com/', eventTypes: ['a'] });
      t.fake.respondWith({ status: 500, body: 'boom' }, 502);
      await t.dispatch('a', {});
      await t.relay();
      expect(await t.worker.runOnce()).toMatchObject({ retried: 1 });
      await Bun.sleep(5);
      expect(await t.worker.runOnce()).toMatchObject({ failed: 1 });
      const [d] = await t.deliveries.list(scope);
      const detail = await t.deliveries.get(scope, d!.id);

      expect(detail).toMatchObject({
        status: 'failed',
        failureReason: 'exhausted',
        lastStatusCode: 502,
      });
      expect(detail.attemptLog.map((a) => [a.n, a.statusCode, a.response])).toEqual([
        [1, 500, 'boom'],
        [2, 502, ''],
      ]);
      expect(await t.deliveries.retry(scope, { status: 'failed' })).toBe(1);
      expect(await t.worker.runOnce()).toMatchObject({ delivered: 1 });
      expect(await t.deliveries.stats()).toMatchObject({ succeeded: 1, failed: 0, pending: 0 });
      await Bun.sleep(2);
      expect(await t.deliveries.prune(0)).toBe(1);
      expect(await t.deliveries.list(scope)).toEqual([]);
    }, 30_000);

    test('endpoints: tenant scoping, paging, update, rotation, delete', async () => {
      const t = await boot(names());
      const ids: string[] = [];

      for (let i = 0; i < 5; i++)
        ids.push(
          (
            await t.endpoints.create(scope, {
              url: `https://h${i}.example.com/`,
              eventTypes: ['a'],
              metadata: { i: String(i) },
            })
          ).endpoint.id,
        );

      await t.endpoints.create(
        { tenant: 'u' },
        { url: 'https://u.example.com/', eventTypes: ['a'] },
      );
      const page1 = await t.endpoints.list(scope, { limit: 3 });
      const page2 = await t.endpoints.list(scope, { limit: 3, after: page1.at(-1)!.id });

      expect([...page1, ...page2].map((e) => e.id)).toEqual([...ids].reverse());
      const up = await t.endpoints.update(scope, ids[0]!, {
        eventTypes: ['a', 'b'],
        enabled: false,
      });

      expect(up).toMatchObject({
        eventTypes: ['a', 'b'],
        enabled: false,
        disabledReason: 'manual',
        metadata: { i: '0' },
      });
      const rot = await t.endpoints.rotateSecret(scope, ids[1]!);

      expect(await t.endpoints.getSecret(scope, ids[1]!)).toBe(rot.secret);
      await t.endpoints.delete(scope, ids[2]!);
      expect(await t.endpoints.list(scope, { limit: 10 })).toHaveLength(4);
    }, 30_000);

    test('several workers deliver each delivery once', async () => {
      const n = names();
      const sql = shared ?? client();
      const first = await boot(
        n,
        { worker: { enabled: false, batchSize: 4, concurrency: 2 } },
        sql,
      );
      const others = await Promise.all(
        [1, 2].map(() =>
          boot(n, { worker: { enabled: false, batchSize: 4, concurrency: 2 } }, shared ?? client()),
        ),
      );

      for (let i = 0; i < 3; i++)
        await first.endpoints.create(scope, {
          url: `https://w${i}.example.com/`,
          eventTypes: ['*'],
        });

      for (let i = 0; i < 6; i++) await first.dispatch(i % 2 ? 'a' : 'b', { i });

      await first.relay();
      const workers = [first, ...others];
      let rounds = 0;

      while ((await first.deliveries.stats()).pending > 0 && rounds++ < 20)
        await Promise.all(workers.map((w) => w.worker.runOnce()));

      const sent = workers.flatMap((w) => w.fake.sent.map((s) => `${s.url}|${s.id}`));

      expect(sent).toHaveLength(18);
      expect(new Set(sent).size).toBe(18);
    }, 60_000);

    test('a message id reused for another tenant or body is refused; secrets swap only if unchanged', async () => {
      const n = names();
      const store = new SqlWebhookStore(client(), { prefix: n.prefix, migrate: true });

      await store.init();
      const msg = { id: 'msg_reuse', tenant: 'a', type: 't', body: '{"secret":1}', createdAt: 1 };

      expect(await store.createDeliveries(msg, ['ep_1'], 1)).toBe(1);
      expect(await store.createDeliveries(msg, ['ep_1'], 2)).toBe(0); // an exact rerun
      await expect(
        store.createDeliveries({ ...msg, tenant: 'b' }, ['ep_2'], 3),
      ).rejects.toBeInstanceOf(WebhookMessageConflictError);
      await expect(
        store.createDeliveries({ ...msg, body: '{}' }, ['ep_3'], 3),
      ).rejects.toBeInstanceOf(WebhookMessageConflictError);
      expect(await store.listDeliveries({})).toHaveLength(1);

      const t = await boot(n);
      const { endpoint } = await t.endpoints.create(scope, {
        url: 'https://h.example.com/',
        eventTypes: ['a'],
      });
      const row = (await store.getEndpoint(endpoint.id))!;
      const stale = { secret: 'stale', previousSecret: null };

      expect(
        await store.swapSecrets(endpoint.id, stale, { secret: 'x', previousSecret: null }),
      ).toBe(false);
      const current = { secret: row.secret, previousSecret: row.previousSecret };

      expect(
        await store.swapSecrets(endpoint.id, current, { secret: 'y', previousSecret: 'z' }),
      ).toBe(true);
      expect(
        await store.swapSecrets(endpoint.id, current, { secret: 'w', previousSecret: null }),
      ).toBe(false);
      expect(await store.getEndpoint(endpoint.id)).toMatchObject({
        secret: 'y',
        previousSecret: 'z',
      });
    }, 30_000);

    test('migrate: false refuses a missing schema, accepts one from migrationSql()', async () => {
      const n = names();
      const sql = client();
      const store = new SqlWebhookStore(sql, { prefix: n.prefix, migrate: false });

      await expect(store.init()).rejects.toBeInstanceOf(WebhookSchemaError);
      const ddl = migrationSql(dialect, { prefix: n.prefix });

      for (const statement of ddl
        .split(';\n')
        .map((s) => s.replace(/;$/, ''))
        .filter(Boolean))
        await sql.unsafe(statement);

      await store.init();
      expect(await store.version()).toBe(1);
      // A store that migrates finds it current and runs nothing.
      await new SqlWebhookStore(sql, { prefix: n.prefix, migrate: true }).init();
    }, 30_000);

    test('incoming: processInTransaction commits the effect once under concurrent deliveries', async () => {
      const t = await boot(names(), {
        outgoing: false,
        receivers: { p: { scheme: 'standard', secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw' } },
      });
      const table = `pay${run}${++seq}`;

      cleanups.push(async () => {
        const admin = shared ?? new SQL({ url: url!, max: 1 });

        await admin.unsafe(`drop table if exists ${table}`);

        if (!shared) await admin.close();
      });
      await t.sql.unsafe(`create table ${table} (id varchar(64) primary key)`);
      const { WebhookVerifier } = await import('bunavel/webhooks');
      const { signWebhook } = await import('bunavel/webhooks/testing');
      const verifier = t.app.get(WebhookVerifier);
      const s = signWebhook({
        scheme: 'standard',
        secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
        payload: { x: 1 },
        id: 'msg_once',
      });
      const outbox = t.app.get(Outbox);
      const results = await Promise.all(
        Array.from({ length: 4 }, async () => {
          const w = await verifier.verify('p', {
            headers: new Headers(s.headers),
            body: new TextEncoder().encode(s.body),
          });

          return outbox.transaction((tx) =>
            w.processInTransaction(tx, (q) =>
              q.unsafe(`insert into ${table} (id) values ('${w.id}')`),
            ),
          );
        }),
      );

      expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
      expect((await t.sql.unsafe(`select * from ${table}`)).length).toBe(1);
    }, 30_000);
  });
