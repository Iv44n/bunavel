// bunavel 0.1.0 created its tables without the bunavel_ prefix. A store booting with default
// names on a database that has the old table and not the new one must refuse, instead of
// quietly starting on a new, empty table.
import { afterEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import { SqlIdempotencyStore } from 'bunavel/idempotency';
import { PostgresLockStore } from 'bunavel/locks';
import { OutboxModule, outboxSchemaSql, type OutboxModuleOptions } from 'bunavel/outbox';
import { SqlSessionStore } from 'bunavel/session';
import { SqlWebhookStore } from 'bunavel/webhooks';
import { bootWorkflows, closeWorkflowApps } from './fixtures/workflows-helpers';

const quiet = { debug() {}, warn() {}, error() {} };
const apps: Application[] = [];
const clients: SQL[] = [];

afterEach(async () => {
  await closeWorkflowApps();

  while (apps.length) await apps.pop()!.close();

  while (clients.length) await clients.pop()!.close();
});

function memory(): SQL {
  const sql = new SQL(':memory:');

  clients.push(sql);

  return sql;
}

async function bootOutbox(options: OutboxModuleOptions): Promise<void> {
  @Module({
    imports: [OutboxModule.forRoot({ logger: quiet, relay: { enabled: false }, ...options })],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();
}

const LEGACY = /from bunavel 0\.1\.0/;

describe('0.1.0 tables', () => {
  test('outbox: refuses, names the option, and boots when told to keep the old tables', async () => {
    const sql = memory();
    const old = { table: 'outbox_messages', inboxTable: 'outbox_inbox' };

    await sql.unsafe(outboxSchemaSql('sqlite', old));
    await expect(bootOutbox({ sql })).rejects.toThrow(
      /found the table "outbox_messages" from bunavel 0\.1\.0 but no "bunavel_outbox_messages".*table: 'outbox_messages', inboxTable: 'outbox_inbox'/,
    );
    apps.length = 0;
    await bootOutbox({ sql, ...old });
  });

  test('outbox: no check once the new tables exist, or with names of your own', async () => {
    const sql = memory();

    await sql.unsafe(
      outboxSchemaSql('sqlite', { table: 'outbox_messages', inboxTable: 'outbox_inbox' }),
    );
    await bootOutbox({ sql, table: 'my_out', inboxTable: 'my_in' });
    await bootOutbox({ sql, table: 'bunavel_outbox_messages' });
    await bootOutbox({ sql: memory() });

    // Both old and new present: the new ones are in use.
    const both = memory();

    await both.unsafe(
      outboxSchemaSql('sqlite', { table: 'outbox_messages', inboxTable: 'outbox_inbox' }),
    );
    await both.unsafe(outboxSchemaSql('sqlite'));
    await bootOutbox({ sql: both });
  });

  test('sessions and idempotency SQL stores', async () => {
    const a = memory();

    await a.unsafe(
      `create table sessions (id text, data text, last_seen integer, expires_at integer)`,
    );
    await expect(new SqlSessionStore(a, { pruneInterval: 0 }).init()).rejects.toThrow(
      /"sessions" from bunavel 0\.1\.0.*table: 'sessions'/,
    );
    await new SqlSessionStore(a, { pruneInterval: 0, table: 'sessions_x' }).init();
    await new SqlSessionStore(a, { pruneInterval: 0, table: 'bunavel_sessions' }).init();

    // The app's own sessions table (an auth library's) is not bunavel's: no check.
    const own = memory();

    await own.unsafe(`create table sessions (token_hash text, user_id text, expires_at integer)`);
    await new SqlSessionStore(own, { pruneInterval: 0 }).init();

    const b = memory();

    await b.unsafe(
      `create table idempotency_keys (idem_key text, fingerprint text, state text, token text, expires_at integer)`,
    );
    await expect(new SqlIdempotencyStore(b, { pruneInterval: 0 }).init()).rejects.toThrow(
      /"idempotency_keys" from bunavel 0\.1\.0.*table: 'idempotency_keys'/,
    );
  });

  test('webhooks and workflows SQL stores', async () => {
    const a = memory();

    await a.unsafe(
      `create table webhook_endpoints (id text, tenant text, event_types text, disabled_reason text, previous_secret text, failing_since integer)`,
    );
    await expect(new SqlWebhookStore(a, { migrate: true }).init()).rejects.toThrow(
      /"webhook_endpoints" from bunavel 0\.1\.0.*prefix: 'webhook_'/,
    );
    await new SqlWebhookStore(a, { migrate: true, prefix: 'hooks_' }).init();

    const b = memory();

    await b.unsafe(
      `create table workflow_instances (id text, name text, version integer, status text, input_hash text, start_token text)`,
    );
    await expect(bootWorkflows([], { store: { sql: b, migrate: true } })).rejects.toThrow(LEGACY);
  });

  test.skipIf(!process.env.TEST_PG_URL)(
    'Postgres lock store: refuses even with createTable on, and mentions the sequence',
    async () => {
      const sql = new SQL(process.env.TEST_PG_URL!);
      const schema = `legacy_${Bun.randomUUIDv7().replaceAll('-', '').slice(-8)}`;

      clients.push(sql);
      await sql.unsafe(`create schema ${schema}`);

      try {
        // A connection whose search_path finds only this schema: "locks" resolves there.
        await sql.unsafe(
          `create table ${schema}.locks (key text, owner text, fencing_token bigint, expires_at timestamptz)`,
        );
        const scoped = new SQL(process.env.TEST_PG_URL!, {
          connection: { search_path: schema },
        });

        clients.push(scoped);
        await expect(new PostgresLockStore(scoped).init()).rejects.toThrow(
          /"locks" from bunavel 0\.1\.0.*locks_fencing_token_seq/,
        );
      } finally {
        await sql.unsafe(`drop schema ${schema} cascade`);
      }
    },
  );
});
