import type { ParentClosePolicy, SerializedError, WorkflowStatus } from '../workflows.types';

/** @internal An instance row, decoded. */
export interface InstanceRecord {
  id: string;
  name: string;
  version: number;
  status: WorkflowStatus;
  input: unknown;
  inputHash: string;
  output: unknown;
  error: SerializedError | undefined;
  customStatus: unknown;
  parentId: string | undefined;
  parentClose: ParentClosePolicy | undefined;
  priority: number | undefined;
  concurrencyKey: string | undefined;
  rateLimitKey: string | undefined;
  scheduleId: string | undefined;
  occurrenceAt: number | undefined;
  timeoutMs: number | undefined;
  deadlineAt: number | undefined;
  availableAt: number | undefined;
  lockedBy: string | undefined;
  lockedUntil: number | undefined;
  executions: number;
  /** Bumped by every wake (signal, child end, cancel) so a running execution notices them. */
  wakes: number;
  cancelRequested: 'cancel' | undefined;
  cancelReason: string | undefined;
  createdAt: number;
  updatedAt: number;
  startedAt: number | undefined;
  finishedAt: number | undefined;
}

/** @internal What `start()` inserts. */
export interface NewInstance {
  id: string;
  name: string;
  version: number;
  input: string | null;
  inputHash: string;
  parentId: string | null;
  parentClose: ParentClosePolicy | null;
  priority: number | null;
  concurrencyKey: string | null;
  rateLimitKey: string | null;
  scheduleId: string | null;
  occurrenceAt: number | null;
  timeoutMs: number | null;
  deadlineAt: number | null;
  availableAt: number;
  createdAt: number;
}

/**
 * @internal Kinds of journal entries. An entry is keyed by (kind, name): a compensation has its
 * step's name, a child result its child's id, a `now()` value `now#<n>` or `now:<name>`.
 */
export type JournalKind =
  | 'step'
  | 'sleep'
  | 'signal'
  | 'any'
  | 'child'
  | 'child-result'
  | 'commit'
  | 'now'
  | 'compensation';

/** @internal One journal row, decoded. */
export interface JournalRecord {
  /** Informational order (when the run first asked for it); entries are keyed by kind and name. */
  seq: number;
  kind: JournalKind;
  name: string;
  state: 'done' | 'failed' | 'pending';
  /** JSON-decoded; undefined when none was recorded. */
  result: unknown;
  error: SerializedError | undefined;
  attempts: number;
  wakeAt: number | undefined;
  progress: unknown;
  startedAt: number;
  finishedAt: number | undefined;
}

/** @internal A signal row, decoded. */
export interface SignalRecord {
  target: string;
  id: string;
  name: string;
  payload: unknown;
  createdAt: number;
}

/** @internal What a signal send inserts. */
export interface NewSignal {
  /** `i:<instance id>` or `k:<key>`. */
  target: string;
  id: string;
  instanceId: string | null;
  key: string | null;
  name: string;
  payload: string | null;
  createdAt: number;
}

/** @internal A keyed signal wait, recorded while the instance is suspended. */
export interface KeyedWait {
  name: string;
  key: string;
  /** Pending signals the wait looked at and passed over (its `match` said no). */
  seen: string[];
}

/** @internal How an execution ends, written in one guarded transaction. */
export interface ExecutionOutcome {
  status: WorkflowStatus;
  output?: string | null;
  error?: SerializedError | null;
  customStatus?: { value: string | null } | undefined;
  availableAt: number | null;
  /** The `wakes` value the execution started with: a later wake makes it available at once. */
  wakesSeen: number;
  /** Journal entries to write with it (pending sleeps and waits, now() values). */
  journal: JournalRecord[];
  keyedWaits: KeyedWait[];
  finishedAt: number | null;
  /** Clear a handled cancel request. */
  clearCancel?: boolean;
  /** The workflow has a concurrency limit: wake instances held back for its group. */
  freeGroup?: boolean;
  /**
   * The instance may have waits rows to clear (its journal had signal waits when loaded).
   * Only `false` lets a save with nothing else to write skip the transaction.
   */
  waitsRows?: boolean;
}

/** @internal A schedule row, decoded. */
export interface ScheduleRecord {
  id: string;
  workflow: string;
  spec: ScheduleSpec;
  source: 'code' | 'api';
  paused: boolean;
  nextAt: number | undefined;
  lastAt: number | undefined;
  fired: number;
  bufferedAt: number | undefined;
  lastInstanceId: string | undefined;
  confirmedAt: number | undefined;
  createdAt: number;
  updatedAt: number;
}

/** @internal The stored, serializable part of a schedule. */
export interface ScheduleSpec {
  cron?: string;
  every?: number;
  tz: string;
  startAt?: number;
  endAt?: number;
  limit?: number;
  missed: 'skip' | 'once' | 'all';
  overlap: 'skip' | 'allow' | 'cancel-previous' | 'buffer-one';
  priority?: number;
  input?: unknown;
  /** Declared with an `input()` function (evaluated by the worker that fires it). */
  dynamicInput?: boolean;
}
