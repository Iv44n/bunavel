import type { DrizzleDatabase } from './drizzle.types';
import { closeClient } from './utils/close-client';
import { ownershipOf } from './utils/ownership';
import { pingClient } from './utils/ping-client';

/**
 * One per database: closes its clients on shutdown when the module owns them (it opened them
 * from `connection`, or `autoCloseConnection` is set), never when they are borrowed (a
 * `client`, `db` or `@bunavel/sql` connection), and pings them for health checks. A database
 * from Drizzle's `withReplicas()` has the primary's client and each replica's.
 */
export class DrizzleConnectionManager {
  readonly owned: boolean;
  private readonly closeTimeout: number;

  constructor(
    readonly name: string,
    readonly db: DrizzleDatabase,
  ) {
    const { owned, closeTimeout } = ownershipOf(db);

    this.owned = owned;
    this.closeTimeout = closeTimeout;
  }

  /** The driver's client (`db.$client`, the primary's with replicas). */
  get client(): unknown {
    return this.db.$client;
  }

  /** Every client: the primary's, then each `withReplicas()` replica's, without repeats. */
  get clients(): unknown[] {
    const replicas = (this.db as { $replicas?: Array<{ $client?: unknown }> }).$replicas ?? [];
    const all = [this.db.$client, ...replicas.map((r) => r.$client)];

    return [...new Set(all.filter((c) => c !== undefined))];
  }

  /** `select 1` on every client; a Bun.sql query is cancelled when `signal` aborts. */
  async ping(signal?: AbortSignal): Promise<void> {
    await Promise.all(this.clients.map((c) => pingClient(c, signal)));
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.owned) return;

    await Promise.all(this.clients.map((c) => closeClient(c, this.closeTimeout)));
  }
}
