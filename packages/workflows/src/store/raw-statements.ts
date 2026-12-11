import type { NewInstance, NewSignal } from '../interfaces/records.interface';
import type { WorkflowDialect } from './dialects/dialect.interface';
import type { RawExecutor } from './executor';
import type { TableNames } from './table-names';

/**
 * @internal The writes that can run in the app's transaction (`start` and `signal`), as raw
 * SQL in the dialect's placeholders, so they go through any driver's transaction. They never
 * need an affected-row count: each row carries a random token, read back to tell "inserted
 * now" from "existed".
 */
export class RawStatements {
  constructor(
    private readonly dialect: WorkflowDialect,
    private readonly names: TableNames,
    private readonly channel: string | undefined,
  ) {}

  /**
   * MySQL: read back with a locking read. Under REPEATABLE READ a plain read uses the
   * transaction's snapshot, which misses a row another transaction committed after it began
   * (the very row that made the insert a no-op).
   */
  private get lockingRead(): string {
    return this.dialect.name === 'mysql' ? ' for update' : '';
  }

  private insert(table: string, row: Record<string, unknown>) {
    const cols = Object.keys(row);
    const { head, tail } = this.dialect.insertIgnore(cols.join(', '));
    const values = cols.map((_, i) => this.dialect.placeholder(i + 1)).join(', ');

    return {
      text: `${head} ${this.names.quote(table)} (${cols.join(', ')}) values (${values}) ${tail}`,
      params: Object.values(row),
    };
  }

  /** Insert the instance unless its id exists. Resolves what's there now. */
  async createInstance(
    ex: RawExecutor,
    row: NewInstance,
    token: string,
  ): Promise<{ created: boolean; name: string; inputHash: string }> {
    const { text, params } = this.insert(this.names.instances, {
      id: row.id,
      name: row.name,
      version: row.version,
      status: 'pending',
      input: row.input,
      input_hash: row.inputHash,
      start_token: token,
      parent_id: row.parentId,
      parent_close: row.parentClose,
      priority: row.priority,
      concurrency_key: row.concurrencyKey,
      rate_limit_key: row.rateLimitKey,
      schedule_id: row.scheduleId,
      occurrence_at: row.occurrenceAt,
      timeout_ms: row.timeoutMs,
      deadline_at: row.deadlineAt,
      available_at: row.availableAt,
      executions: 0,
      wakes: 0,
      created_at: row.createdAt,
      updated_at: row.createdAt,
    });

    await ex.run(text, params);
    const p = this.dialect.placeholder(1);
    const [found] = await ex.run(
      `select name, input_hash, start_token from ${this.names.quote(this.names.instances)} where id = ${p}${this.lockingRead}`,
      [row.id],
      true,
    );

    if (!found) throw new Error(`workflow instance "${row.id}" vanished right after its insert`);

    const created = found.start_token === token;

    if (created) await this.notify(ex);

    return { created, name: String(found.name), inputHash: String(found.input_hash) };
  }

  /**
   * Insert a signal unless its (target, id) exists, then wake its target: the instance, or the
   * instances waiting on its key (serialized with them on the key's lock row, so a wait that
   * suspends concurrently either sees this signal or is woken by it).
   */
  async insertSignal(ex: RawExecutor, s: NewSignal, token: string, now: number): Promise<boolean> {
    const q = this.names.quote;
    const ph = (n: number) => this.dialect.placeholder(n);

    if (s.key !== null && this.dialect.name !== 'sqlite')
      await this.lockRow(ex, `sig:${s.name}:${s.key}`);

    const { text, params } = this.insert(this.names.signals, {
      target: s.target,
      id: s.id,
      instance_id: s.instanceId,
      signal_key: s.key,
      name: s.name,
      payload: s.payload,
      token,
      created_at: s.createdAt,
    });

    await ex.run(text, params);
    const [found] = await ex.run(
      `select token from ${q(this.names.signals)} where target = ${ph(1)} and id = ${ph(2)}${this.lockingRead}`,
      [s.target, s.id],
      true,
    );

    if (found?.token !== token) return false;

    const wake = `update ${q(this.names.instances)} set wakes = wakes + 1, updated_at = ${ph(1)},
      available_at = case when status = 'suspended' then ${ph(2)} else available_at end`;

    if (s.instanceId !== null)
      await ex.run(`${wake} where id = ${ph(3)}`, [now, now, s.instanceId]);
    else
      await ex.run(
        `${wake} where id in (select instance_id from ${q(this.names.waits)} where name = ${ph(3)} and wait_key = ${ph(4)})`,
        [now, now, s.name, s.key],
      );

    await this.notify(ex);

    return true;
  }

  private async lockRow(ex: RawExecutor, key: string): Promise<void> {
    const t = this.names.quote(this.names.locks);
    const p = this.dialect.placeholder(1);

    await ex.run(
      this.dialect.name === 'mysql'
        ? `insert into ${t} (lock_key) values (${p}) on duplicate key update lock_key = lock_key`
        : `insert into ${t} (lock_key) values (${p}) on conflict (lock_key) do update set lock_key = excluded.lock_key`,
      [key],
    );
  }

  /** Postgres: NOTIFY in the transaction (delivered on commit, dropped on rollback). */
  private async notify(ex: RawExecutor): Promise<void> {
    if (!this.channel) return;

    await ex.run(`select pg_notify(${this.dialect.placeholder(1)}, '')`, [this.channel]);
  }
}
