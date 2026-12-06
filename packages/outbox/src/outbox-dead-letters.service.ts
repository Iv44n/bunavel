import type { SQL } from 'bun';
import { inject } from '@bunavel/core';
import { changed, OutboxStore } from './dialects/outbox-store';
import { OutboxError } from './errors';
import type {
  DeadLetterFilter,
  DeadLetterQuery,
  DeadLetterTarget,
  OutboxDeadLetter,
} from './interfaces/dead-letter.interface';
import type { OutboxRow } from './interfaces/outbox-dialect.interface';
import { toDeadLetter } from './utils/rows';

/**
 * Dead-lettered messages (Nest's `OutboxDeadLetters`): `inject(OutboxDeadLetters)`. They
 * stay in the message table with status `dead` until requeued or purged. A requeued
 * message keeps its id, so inboxes skip consumers that already handled it.
 */
export class OutboxDeadLetters {
  private readonly store = inject(OutboxStore);

  /** Newest first. */
  async list(query: DeadLetterQuery = {}): Promise<OutboxDeadLetter[]> {
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0)
      throw new RangeError('OutboxDeadLetters.list: limit must be >= 1 and offset >= 0');
    const rows = await this.store.exec(
      (sql) => sql<OutboxRow[]>`
        select * from ${sql(this.store.names.messages)}
         where ${where(sql, { topic: query.topic, key: query.key })}
         order by failed_at desc, seq desc
         limit ${limit} offset ${offset}`,
    );
    return rows.map(toDeadLetter);
  }

  async get(id: string): Promise<OutboxDeadLetter | undefined> {
    const [row] = await this.store.exec(
      (sql) => sql<OutboxRow[]>`
        select * from ${sql(this.store.names.messages)} where ${where(sql, { ids: [id] })}`,
    );
    return row ? toDeadLetter(row) : undefined;
  }

  /** Put dead letters back in line (attempts reset, due now). Returns how many. */
  async requeue(target: DeadLetterTarget): Promise<number> {
    const filter = filterOf(target, 'requeue');
    const result = await this.store.exec(
      (sql) => sql`
        update ${sql(this.store.names.messages)}
           set status = 'pending', attempts = 0, available_at = ${this.store.now(sql)},
               dead_reason = null, failed_at = null, locked_until = null, locked_by = null
         where ${where(sql, filter)}`,
    );
    return changed(result);
  }

  /** Delete dead letters for good. Returns how many. */
  async purge(target: DeadLetterTarget): Promise<number> {
    const filter = filterOf(target, 'purge');
    const result = await this.store.exec(
      (sql) => sql`delete from ${sql(this.store.names.messages)} where ${where(sql, filter)}`,
    );
    return changed(result);
  }
}

function filterOf(target: DeadLetterTarget, what: string): DeadLetterFilter {
  if (typeof target === 'string') return { ids: [target] };
  if (Array.isArray(target)) return { ids: target };
  if (typeof target !== 'object' || target === null)
    throw new TypeError(`OutboxDeadLetters.${what}: pass an id, ids or a filter`);
  const { ids, topic, key, failedBefore, all } = target;
  if (
    all !== true &&
    ids === undefined &&
    topic === undefined &&
    key === undefined &&
    !failedBefore
  )
    throw new OutboxError(
      `OutboxDeadLetters.${what}: an empty filter would match every dead letter; pass { all: true } to mean that`,
    );
  return target;
}

/** `status = 'dead'` and the filter's conditions, as one fragment. */
function where(sql: SQL, f: DeadLetterFilter): SQL.Query<unknown> {
  if (f.ids !== undefined && f.ids.length === 0) return sql`1 = 0`;
  return sql`status = 'dead'
    ${f.ids ? sql`and id in ${sql(f.ids)}` : sql``}
    ${f.topic !== undefined ? sql`and topic = ${f.topic}` : sql``}
    ${f.key !== undefined ? sql`and message_key = ${f.key}` : sql``}
    ${f.failedBefore ? sql`and failed_at < ${f.failedBefore.getTime()}` : sql``}`;
}
