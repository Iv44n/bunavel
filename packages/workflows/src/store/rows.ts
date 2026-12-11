import type {
  InstanceRecord,
  JournalKind,
  JournalRecord,
  ScheduleRecord,
  ScheduleSpec,
  SignalRecord,
} from '../interfaces/records.interface';
import { fromJson, isSerializedError } from '../utils/json';
import type { ParentClosePolicy, SerializedError, WorkflowStatus } from '../workflows.types';

type Row = Record<string, unknown>;

/** A number column (bigints may come back as strings). */
export function num(value: unknown): number {
  return typeof value === 'number' ? value : Number(value);
}

/** A nullable number column. */
export function opt(value: unknown): number | undefined {
  return value === null || value === undefined ? undefined : num(value);
}

function str(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : String(value);
}

function err(value: unknown): SerializedError | undefined {
  const parsed = fromJson(value);

  return isSerializedError(parsed) ? parsed : undefined;
}

export function decodeInstance(r: Row): InstanceRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    version: num(r.version),
    status: String(r.status) as WorkflowStatus,
    input: fromJson(r.input),
    inputHash: String(r.input_hash),
    output: fromJson(r.output),
    error: err(r.error),
    customStatus: fromJson(r.custom_status),
    parentId: str(r.parent_id),
    parentClose: str(r.parent_close) as ParentClosePolicy | undefined,
    priority: opt(r.priority),
    concurrencyKey: str(r.concurrency_key),
    rateLimitKey: str(r.rate_limit_key),
    scheduleId: str(r.schedule_id),
    occurrenceAt: opt(r.occurrence_at),
    timeoutMs: opt(r.timeout_ms),
    deadlineAt: opt(r.deadline_at),
    availableAt: opt(r.available_at),
    lockedBy: str(r.locked_by),
    lockedUntil: opt(r.locked_until),
    executions: num(r.executions),
    wakes: num(r.wakes),
    cancelRequested: r.cancel_requested === 'cancel' ? 'cancel' : undefined,
    cancelReason: str(r.cancel_reason),
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
    startedAt: opt(r.started_at),
    finishedAt: opt(r.finished_at),
  };
}

export function decodeJournal(r: Row): JournalRecord {
  return {
    seq: num(r.seq),
    kind: String(r.kind) as JournalKind,
    name: String(r.name),
    state: String(r.state) as JournalRecord['state'],
    result: fromJson(r.result),
    error: err(r.error),
    attempts: num(r.attempts),
    wakeAt: opt(r.wake_at),
    progress: fromJson(r.progress),
    startedAt: num(r.started_at),
    finishedAt: opt(r.finished_at),
  };
}

export function decodeSignal(r: Row): SignalRecord {
  return {
    target: String(r.target),
    id: String(r.id),
    name: String(r.name),
    payload: fromJson(r.payload),
    createdAt: num(r.created_at),
  };
}

export function decodeSchedule(r: Row): ScheduleRecord {
  return {
    id: String(r.id),
    workflow: String(r.workflow),
    spec: fromJson(r.spec) as ScheduleSpec,
    source: r.source === 'code' ? 'code' : 'api',
    paused: num(r.paused) === 1,
    nextAt: opt(r.next_at),
    lastAt: opt(r.last_at),
    fired: num(r.fired),
    bufferedAt: opt(r.buffered_at),
    lastInstanceId: str(r.last_instance_id),
    confirmedAt: opt(r.confirmed_at),
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
  };
}

/** A journal record as a row to write. */
export function encodeJournal(instanceId: string, e: JournalRecord): Row {
  return {
    instance_id: instanceId,
    seq: e.seq,
    kind: e.kind,
    name: e.name,
    state: e.state,
    result: e.result === undefined ? null : JSON.stringify(e.result),
    error: e.error ? JSON.stringify(e.error) : null,
    attempts: e.attempts,
    wake_at: e.wakeAt ?? null,
    progress: e.progress === undefined ? null : JSON.stringify(e.progress),
    started_at: e.startedAt,
    finished_at: e.finishedAt ?? null,
  };
}

/** Rows a write changed, across adapters. */
export function changed(result: { affectedRows?: number | null; count?: number | null }): number {
  return Number(result.affectedRows ?? result.count ?? 0);
}
