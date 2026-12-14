import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { auditEvents } from '../database/schema';
import type { AuditEntry, AuditEvent } from './interfaces/audit-event.interface';

@Injectable()
export class AuditService {
  @InjectDrizzle() private readonly db!: Db;

  /**
   * Records an event. Called from a `@Transactional()` method, the insert runs in that
   * transaction, so the change and its audit entry commit (or roll back) together.
   */
  async record(entry: AuditEntry): Promise<void> {
    await this.db.insert(auditEvents).values({ ...entry, data: entry.data ?? {} });
  }

  /** The organization's newest events first, `limit` at a time, older than `before` if given. */
  async list(orgId: string, page: { limit: number; before?: string }): Promise<AuditEvent[]> {
    return this.db
      .select({
        // bigint ids go out as strings: JSON numbers lose precision past 2^53.
        id: sql<string>`${auditEvents.id}::text`,
        actorId: auditEvents.actorId,
        action: auditEvents.action,
        target: auditEvents.target,
        data: auditEvents.data,
        createdAt: auditEvents.createdAt,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.orgId, orgId),
          page.before ? lt(auditEvents.id, BigInt(page.before)) : undefined,
        ),
      )
      .orderBy(desc(auditEvents.id))
      .limit(page.limit);
  }
}
