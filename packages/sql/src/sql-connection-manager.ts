import { InjectionToken } from '@bunavel/core';
import type { Sql } from './sql.constants';
import { closeTimeouts } from './sql.providers';

/** Closes the pool on shutdown and exposes a health check. One per connection. */
export class SqlConnectionManager {
  /** Seconds to wait for in-flight queries on shutdown. */
  readonly closeTimeout: number;

  constructor(
    readonly name: string,
    private readonly sql: Sql,
  ) {
    this.closeTimeout = closeTimeouts.get(sql) ?? 5;
  }

  async check(): Promise<{
    name: string;
    status: 'up' | 'down';
    latencyMs?: number;
    error?: string;
  }> {
    const start = performance.now();

    try {
      await this.sql`select 1`;

      return { name: this.name, status: 'up', latencyMs: +(performance.now() - start).toFixed(2) };
    } catch (error) {
      return { name: this.name, status: 'down', error: (error as Error).message };
    }
  }

  async onApplicationShutdown() {
    await this.sql.close({ timeout: this.closeTimeout });
  }
}

const managerTokens = new Map<string, InjectionToken<SqlConnectionManager>>();

export function managerTokenFor(name: string | undefined): InjectionToken<SqlConnectionManager> {
  const key = name ?? 'default';
  let t = managerTokens.get(key);

  if (!t)
    managerTokens.set(
      key,
      (t = new InjectionToken<SqlConnectionManager>(`SqlConnectionManager(${key})`)),
    );

  return t;
}
