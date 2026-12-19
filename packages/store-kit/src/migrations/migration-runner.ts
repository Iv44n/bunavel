import type { SQL } from 'bun';
import type { MigrationPlan } from '../interfaces/migration-plan.interface';
import type { MigrationScriptOptions } from '../interfaces/migration-script-options.interface';
import type { MigrationStep } from '../interfaces/migration-step.interface';
import { isMissingTable } from '../utils/is-missing-table';
import { retryStatement } from '../utils/retry-statement';
import { versionRowSql } from '../utils/version-row-sql';
import { withMigrationLock } from '../utils/with-migration-lock';

const never = (): boolean => false;

/**
 * Versioned migrations for one store's tables: each applied version is a row of the plan's
 * versions table, steps run in order and forward only, and a run applies only what the
 * database is missing. The same steps print as a script for a migration tool.
 */
export class MigrationRunner {
  constructor(readonly plan: MigrationPlan) {}

  /** The newest version (0 with no steps). */
  get latest(): number {
    return this.plan.steps.at(-1)?.version ?? 0;
  }

  /**
   * Apply the steps the database is missing, under the plan's lock if it has one. Resolves the
   * versions applied, oldest first.
   */
  run(sql: SQL): Promise<number[]> {
    const lock = this.plan.lock;

    if (!lock) return this.apply(sql);

    return withMigrationLock(sql, this.plan.dialect, lock, (tx) => this.apply(tx));
  }

  /** The highest version recorded; errors as the plan's `versionErrors` says. */
  async version(sql: SQL): Promise<number> {
    try {
      return await this.readVersion(sql);
    } catch (error) {
      if (this.isNoVersions(error)) return 0;

      throw error;
    }
  }

  /** The highest version recorded, 0 when none is; any error (a missing table too) is thrown. */
  async readVersion(sql: SQL): Promise<number> {
    const [row] = await sql<
      Array<{ v: unknown }>
    >`select max(version) as v from ${sql(this.plan.table)}`;

    return row?.v === null || row?.v === undefined ? 0 : Number(row.v);
  }

  /**
   * The DDL of the steps after `from` for a migration tool, each statement ending in `;`, with
   * the version rows the store checks at boot. From 0 it starts with the versions table.
   */
  script(options: MigrationScriptOptions = {}): string {
    const { dialect, table, tableSql } = this.plan;
    const from = options.from ?? 0;
    const out = from === 0 && tableSql !== undefined ? [tableSql] : [];

    for (const step of this.plan.steps) {
      if (step.version <= from) continue;

      out.push(
        ...step.statements,
        versionRowSql(dialect, table, step.version, options.appliedAt ?? '0', options.conflict),
      );
    }

    return out.map((s) => `${s};`).join('\n');
  }

  private async apply(sql: SQL): Promise<number[]> {
    if (this.plan.tableSql !== undefined) await this.statement(sql, this.plan.tableSql);

    const applied: number[] = [];

    for (const step of this.pendingOf(await this.recorded(sql))) {
      for (const statement of step.statements) await this.statement(sql, statement);

      await this.record(sql, step.version);
      applied.push(step.version);
    }

    return applied;
  }

  private pendingOf(recorded: ReadonlySet<number>): MigrationStep[] {
    if (this.plan.pending === 'after-latest') {
      const at = Math.max(0, ...recorded);

      return this.plan.steps.filter((s) => s.version > at);
    }

    return this.plan.steps.filter((s) => !recorded.has(s.version));
  }

  private async recorded(sql: SQL): Promise<Set<number>> {
    try {
      const rows = await sql<Array<{ version: unknown }>>`
        select version from ${sql(this.plan.table)}`;

      return new Set(rows.map((r) => Number(r.version)));
    } catch (error) {
      if (this.isNoVersions(error)) return new Set();

      throw error;
    }
  }

  private isNoVersions(error: unknown): boolean {
    return this.plan.versionErrors === 'any' || isMissingTable(error);
  }

  private async statement(sql: SQL, text: string): Promise<void> {
    try {
      await retryStatement(() => sql.unsafe(text), this.plan.retry ?? never);
    } catch (error) {
      if (this.plan.skip?.(error)) return;

      throw this.plan.statementError ? this.plan.statementError(error) : error;
    }
  }

  /** The version's row, ignoring one another instance recorded first. */
  private async record(sql: SQL, version: number): Promise<void> {
    const t = sql(this.plan.table);
    const at = this.plan.appliedAtSql ? sql.unsafe(this.plan.appliedAtSql) : Date.now();

    if (this.plan.dialect === 'mysql')
      await sql`insert ignore into ${t} (version, applied_at) values (${version}, ${at})`;
    else
      await sql`insert into ${t} (version, applied_at) values (${version}, ${at})
                on conflict (version) do nothing`;
  }
}
