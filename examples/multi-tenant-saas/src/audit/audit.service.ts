import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { SQL } from 'bun';
import type { AuditEntry, AuditEvent } from './interfaces/audit-event.interface';

@Injectable()
export class AuditService {
  private readonly sql = inject(Sql);

  /**
   * Records an event on `db`: pass the transaction that made the change, so the change and its
   * audit entry commit (or roll back) together.
   */
  async record(db: SQL, entry: AuditEntry): Promise<void> {
    await db`
      insert into audit_events (org_id, actor_id, action, target, data)
      values (${entry.orgId}, ${entry.actorId}, ${entry.action}, ${entry.target},
              ${db.json(entry.data ?? {})})`;
  }

  /** The organization's newest events first, `limit` at a time, older than `before` if given. */
  list(orgId: string, page: { limit: number; before?: string }): Promise<AuditEvent[]> {
    return this.sql<AuditEvent[]>`
      select id::text, actor_id as "actorId", action, target, data, created_at as "createdAt"
      from audit_events
      where org_id = ${orgId} ${page.before ? this.sql`and id < ${page.before}` : this.sql``}
      -- The table's id, not the text column of the same name in the select list.
      order by audit_events.id desc
      limit ${page.limit}`;
  }
}
