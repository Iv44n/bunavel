import type { SQL } from 'bun';
import { checkLegacyTable } from '@bunavel/sql';
import type { WebhookDeliveryStats } from '../../interfaces/delivery.interface';
import type {
  AttemptRow,
  DeliveryQuery,
  DeliveryRow,
  DeliveryUpdate,
  EndpointPatch,
  EndpointRow,
  MessageRow,
  SecretPair,
  WebhookStore,
} from '../../interfaces/store.interface';
import { claimRows } from './claim';
import { swapSecrets, updateEndpointIf } from './endpoint-writes';
import { insertDeliveries } from './insert-deliveries';
import {
  changed,
  deliveryStats,
  getDelivery,
  listAttempts,
  listDeliveries,
  pruneDeliveries,
  retryDeliveries,
} from './delivery-queries';
import { deliveryFrom, endpointColumns, endpointFrom, messageFrom, patchColumns } from './rows';
import { migrateSchema, schemaVersion } from './migrator';
import { webhookTables, type WebhookDialectName, type WebhookTables } from './schema';

type Raw = Record<string, unknown>;

/** The dialect of a Bun SQL client, from the adapter its URL or options chose. */
export function dialectOf(sql: SQL): WebhookDialectName {
  const adapter = (sql as { options?: { adapter?: string } }).options?.adapter ?? 'postgres';

  if (adapter === 'mariadb' || adapter === 'mysql') return 'mysql';

  if (adapter === 'postgres' || adapter === 'sqlite') return adapter;

  throw new TypeError(`webhook store: unsupported Bun.sql adapter "${adapter}"`);
}

export interface SqlWebhookStoreConfig {
  /** Table name prefix. Default `'bunavel_webhook_'`. */
  prefix?: string;
  /** Create or upgrade the tables in `init()`. Default true unless NODE_ENV=production. */
  migrate?: boolean;
}

/**
 * Endpoints, messages, deliveries and attempts on a Bun SQL client: Postgres, MySQL 8 or
 * SQLite. Claims use `FOR UPDATE SKIP LOCKED` (SQLite: its single writer), so any number of
 * workers on any number of instances share the work. Every write is fenced by the claim
 * token, so a worker that lost its lease can't overwrite another's result.
 *
 * On SQLite (one connection) each statement runs in a transaction of its own, which waits
 * for one the app has open instead of joining it: don't call the webhooks services from
 * inside an open `sql.begin()` on the same SQLite client.
 */
export class SqlWebhookStore implements WebhookStore {
  readonly dialect: WebhookDialectName;
  readonly tables: WebhookTables;
  private readonly migrate: boolean;
  private readonly defaultPrefix: boolean;
  private ready: Promise<void> | undefined;

  constructor(
    readonly sql: SQL,
    config: SqlWebhookStoreConfig = {},
  ) {
    this.dialect = dialectOf(sql);
    this.tables = webhookTables(this.dialect, config.prefix);
    this.migrate = config.migrate ?? process.env.NODE_ENV !== 'production';
    this.defaultPrefix = config.prefix === undefined;
  }

  private exec<T>(fn: (sql: SQL) => Promise<T>): Promise<T> {
    if (this.dialect !== 'sqlite') return fn(this.sql);

    return this.sql.begin('immediate', (tx) => fn(tx)) as Promise<T>;
  }

  /** Create or upgrade the schema (`migrate`), else check it's current. Once. */
  init(): Promise<void> {
    return (this.ready ??= this.setUp().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    }));
  }

  private async setUp(): Promise<void> {
    if (this.defaultPrefix)
      await checkLegacyTable(this.sql, {
        legacy: 'webhook_endpoints',
        current: this.tables.endpoints,
        owner: 'webhook store',
        columns: ['tenant', 'event_types', 'disabled_reason', 'previous_secret', 'failing_since'],
        keep: "prefix: 'webhook_'",
        explicit: "prefix: 'bunavel_webhook_'",
        note: 'Rename every webhook_* table (endpoints, messages, deliveries, attempts, migrations) the same way.',
      });

    await migrateSchema(this.sql, this.dialect, this.tables, this.migrate);
  }

  /** The applied schema version, 0 when the tables don't exist. */
  version(): Promise<number> {
    return schemaVersion(this.sql, this.tables);
  }

  // ---- endpoints ----

  insertEndpoint(row: EndpointRow): Promise<void> {
    return this.exec(async (sql) => {
      await sql`insert into ${sql(this.tables.endpoints)} ${sql(endpointColumns(row))}`;
    });
  }

  getEndpoint(id: string, tenant?: string): Promise<EndpointRow | undefined> {
    return this.exec(async (sql) => {
      const e = sql(this.tables.endpoints);
      const rows = await (tenant === undefined
        ? sql<Raw[]>`select * from ${e} where id = ${id}`
        : sql<Raw[]>`select * from ${e} where id = ${id} and tenant = ${tenant}`);

      return rows[0] ? endpointFrom(rows[0]) : undefined;
    });
  }

  listEndpoints(
    tenant: string | undefined,
    page: { limit: number; after?: string },
  ): Promise<EndpointRow[]> {
    return this.exec(async (sql) => {
      const e = sql(this.tables.endpoints);
      const byTenant = tenant === undefined ? sql`1 = 1` : sql`tenant = ${tenant}`;
      const after = page.after === undefined ? sql`` : sql`and id < ${page.after}`;
      const rows = await sql<Raw[]>`
        select * from ${e} where ${byTenant} ${after} order by id desc limit ${page.limit}`;

      return rows.map(endpointFrom);
    });
  }

  updateEndpoint(id: string, patch: EndpointPatch): Promise<EndpointRow | undefined> {
    return this.exec(async (sql) => {
      const e = sql(this.tables.endpoints);
      const columns = patchColumns(patch);

      if (Object.keys(columns).length > 0)
        await sql`update ${e} set ${sql(columns)} where id = ${id}`;

      const rows = await sql<Raw[]>`select * from ${e} where id = ${id}`;

      return rows[0] ? endpointFrom(rows[0]) : undefined;
    });
  }

  updateEndpointIf(
    id: string,
    expected: { failingSince: number | null; enabled?: boolean; pausedUntil?: number | null },
    patch: EndpointPatch,
  ): Promise<boolean> {
    return this.exec((sql) => updateEndpointIf(sql, this.tables, id, expected, patch));
  }

  swapSecrets(id: string, expected: SecretPair, next: SecretPair): Promise<boolean> {
    return this.exec((sql) => swapSecrets(sql, this.tables, id, expected, next));
  }

  deleteEndpoint(id: string, tenant: string): Promise<boolean> {
    return this.exec(async (sql) => {
      const r =
        await sql`delete from ${sql(this.tables.endpoints)} where id = ${id} and tenant = ${tenant}`;

      return changed(r) > 0;
    });
  }

  enabledEndpoints(tenant: string): Promise<EndpointRow[]> {
    return this.exec(async (sql) => {
      const rows = await sql<Raw[]>`
        select * from ${sql(this.tables.endpoints)} where tenant = ${tenant} and enabled = 1`;

      return rows.map(endpointFrom);
    });
  }

  // ---- messages and deliveries ----

  createDeliveries(
    message: MessageRow,
    endpointIds: readonly string[],
    now: number,
  ): Promise<number> {
    return this.exec((sql) =>
      insertDeliveries(sql, this.dialect, this.tables, message, endpointIds, now),
    );
  }

  getMessage(id: string): Promise<MessageRow | undefined> {
    return this.exec(async (sql) => {
      const rows = await sql<Raw[]>`select * from ${sql(this.tables.messages)} where id = ${id}`;

      return rows[0] ? messageFrom(rows[0]) : undefined;
    });
  }

  async claimDeliveries(
    batch: number,
    leaseMs: number,
    token: string,
    now: number,
  ): Promise<DeliveryRow[]> {
    const rows = await this.exec((sql) =>
      claimRows(this.dialect, sql, this.tables, batch, leaseMs, token, now),
    );

    return rows.map(deliveryFrom).sort((a, b) => (a.nextAttemptAt ?? 0) - (b.nextAttemptAt ?? 0));
  }

  completeAttempt(
    id: string,
    token: string,
    update: DeliveryUpdate,
    attempt: AttemptRow | undefined,
    now: number,
  ): Promise<boolean> {
    const write = async (sql: SQL): Promise<boolean> => {
      const r = await sql`
        update ${sql(this.tables.deliveries)}
           set status = ${update.status}, next_attempt_at = ${update.nextAttemptAt},
               last_status_code = ${update.lastStatusCode}, last_error = ${update.lastError},
               failure_reason = ${update.failureReason}, completed_at = ${update.completedAt},
               locked_until = null, locked_by = null, updated_at = ${now}
         where id = ${id} and locked_by = ${token} and status = 'pending'`;

      if (changed(r) === 0) return false;

      if (attempt)
        await sql`insert into ${sql(this.tables.attempts)} ${sql({
          delivery_id: attempt.deliveryId,
          n: attempt.n,
          started_at: attempt.startedAt,
          duration_ms: attempt.durationMs,
          status_code: attempt.statusCode,
          ok: attempt.ok ? 1 : 0,
          error: attempt.error,
          response: attempt.response,
        })}`;

      return true;
    };

    // One transaction, so the attempt is logged exactly when the state change lands.
    if (this.dialect === 'sqlite') return this.exec(write);

    return this.sql.begin((tx) => write(tx)) as Promise<boolean>;
  }

  releaseDeliveries(
    ids: readonly string[],
    token: string,
    now: number,
    nextAttemptAt?: number,
    charge = false,
  ): Promise<number> {
    if (ids.length === 0) return Promise.resolve(0);

    return this.exec(async (sql) => {
      const r = await sql`
        update ${sql(this.tables.deliveries)}
           set locked_until = null, locked_by = null, attempts = attempts - ${charge ? 0 : 1},
               next_attempt_at = ${nextAttemptAt ?? now}, updated_at = ${now}
         where id in ${sql([...ids])} and locked_by = ${token} and status = 'pending'`;

      return changed(r);
    });
  }

  failPending(endpointId: string, reason: string, now: number): Promise<string[]> {
    return this.exec(async (sql) => {
      const d = sql(this.tables.deliveries);
      const rows = await sql<Array<{ id: string }>>`
        select id from ${d} where endpoint_id = ${endpointId} and status = 'pending'`;

      if (rows.length === 0) return [];

      const ids = rows.map((r) => r.id);

      await sql`
        update ${d}
           set status = 'failed', failure_reason = ${reason}, next_attempt_at = null,
               locked_until = null, locked_by = null, completed_at = ${now}, updated_at = ${now}
         where id in ${sql(ids)} and status = 'pending'`;

      return ids;
    });
  }

  listDeliveries(q: DeliveryQuery): Promise<DeliveryRow[]> {
    return this.exec((sql) => listDeliveries(sql, this.tables, q));
  }

  getDelivery(id: string, tenant?: string): Promise<DeliveryRow | undefined> {
    return this.exec((sql) => getDelivery(sql, this.tables, id, tenant));
  }

  listAttempts(deliveryId: string): Promise<AttemptRow[]> {
    return this.exec((sql) => listAttempts(sql, this.tables, deliveryId));
  }

  retryDeliveries(q: DeliveryQuery, now: number): Promise<number> {
    return this.exec((sql) => retryDeliveries(sql, this.tables, q, now));
  }

  stats(tenant: string | undefined, now: number): Promise<WebhookDeliveryStats> {
    return this.exec((sql) => deliveryStats(sql, this.tables, tenant, now));
  }

  prune(before: number, limit: number): Promise<number> {
    const run = (sql: SQL) => pruneDeliveries(sql, this.tables, before, limit);

    // One transaction, so the deletes see one state of the log.
    if (this.dialect === 'sqlite') return this.exec(run);

    return this.sql.begin((tx) => run(tx)) as Promise<number>;
  }
}
