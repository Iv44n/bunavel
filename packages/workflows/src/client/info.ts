import type { JournalEntryInfo, WorkflowInstanceInfo } from '../interfaces/client.interface';
import type { InstanceRecord, JournalRecord } from '../interfaces/records.interface';

const date = (t: number | undefined) => (t === undefined ? undefined : new Date(t));

/** @internal An instance record as the client shows it. */
export function toInfo(r: InstanceRecord): WorkflowInstanceInfo {
  return {
    id: r.id,
    workflow: r.name,
    version: r.version,
    status: r.status,
    input: r.input,
    output: r.output,
    error: r.error,
    customStatus: r.customStatus,
    parentId: r.parentId,
    parentClose: r.parentClose,
    priority: r.priority,
    concurrencyKey: r.concurrencyKey,
    rateLimitKey: r.rateLimitKey,
    scheduleId: r.scheduleId,
    executions: r.executions,
    deadlineAt: date(r.deadlineAt),
    availableAt: date(r.availableAt),
    createdAt: new Date(r.createdAt),
    updatedAt: new Date(r.updatedAt),
    startedAt: date(r.startedAt),
    finishedAt: date(r.finishedAt),
  };
}

export function toJournalInfo(e: JournalRecord): JournalEntryInfo {
  return {
    seq: e.seq,
    kind: e.kind,
    name: e.name,
    state: e.state,
    result: e.result,
    error: e.error,
    attempts: e.attempts,
    wakeAt: date(e.wakeAt),
    startedAt: new Date(e.startedAt),
    finishedAt: date(e.finishedAt),
  };
}
