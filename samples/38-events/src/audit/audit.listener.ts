import { Injectable } from 'bunavel';
import { OnEvent } from 'bunavel/events';
import type { AuditEntry } from './interfaces/audit-entry.interface';

/** Keeps a log of every cat event, and counts the top-level ones. */
@Injectable()
export class AuditListener {
  readonly entries: AuditEntry[] = [];
  readonly counts: Record<string, number> = {};
  private nextSeq = 1;

  // `**` matches any number of segments: cat.created, cat.adopted, cat.vet.checkup, ...
  @OnEvent('cat.**')
  record(payload: { id?: number; cat?: { id: number } }, event: string | symbol) {
    const catId = payload.cat?.id ?? payload.id;

    this.entries.push({ seq: this.nextSeq++, event: String(event), catId });
  }

  // `*` matches one segment only: cat.created and cat.adopted, but not cat.vet.checkup.
  // async: true runs it after the current task, so emit() doesn't wait for it.
  @OnEvent('cat.*', { async: true })
  count(_payload: unknown, event: string | symbol) {
    const name = String(event);

    this.counts[name] = (this.counts[name] ?? 0) + 1;
  }
}
