import type {
  Duration,
  ParentClosePolicy,
  SerializedError,
  WorkflowStatus,
} from '../workflows.types';

/**
 * An open transaction to start (or signal) in, so the instance commits or rolls back with your
 * writes: `sql.begin()`'s handle (or a savepoint's), a Drizzle transaction, a Prisma
 * interactive transaction client, or a TypeORM transaction's `EntityManager`. The bare client
 * (pool, database, `dataSource.manager`) is refused: it would commit on its own.
 */
export type WorkflowTransaction = unknown;

export interface StartWorkflowOptions {
  /** Instance id. Default a UUIDv7. Starting an id again with the same input returns it. */
  id?: string;
  transaction?: WorkflowTransaction;
  /** 1 runs first; instances without one run before any with one. */
  priority?: number;
  concurrencyKey?: string;
  rateLimitKey?: string;
  /** Run deadline (overrides the workflow's); `false` for none. */
  timeout?: Duration | false;
  /** Which registered version runs it. Default the highest. */
  version?: number;
}

export interface WorkflowHandle<O = unknown> {
  readonly id: string;
  /** False when an instance with this id (and the same input) already existed. */
  readonly created: boolean;
  /** Wait for the output; rejects with `WorkflowFailedError` if it doesn't complete. */
  result(options?: ResultOptions): Promise<O>;
}

export interface ResultOptions {
  /** Give up waiting (the instance keeps running): `WorkflowResultTimeoutError`. */
  timeout?: Duration;
  signal?: AbortSignal;
}

export interface SignalOptions {
  /** Dedupe id: sending it again to the same target is a no-op (`created: false`). */
  id?: string;
  transaction?: WorkflowTransaction;
}

/** A signal's target: an instance id, or a key that `waitForSignal(..., { key })` waits on. */
export type SignalTarget = string | { id: string } | { key: string };

export interface JournalEntryInfo {
  readonly seq: number;
  readonly kind: string;
  readonly name: string;
  readonly state: 'done' | 'failed' | 'pending';
  readonly result: unknown;
  readonly error: SerializedError | undefined;
  readonly attempts: number;
  readonly wakeAt: Date | undefined;
  readonly startedAt: Date;
  readonly finishedAt: Date | undefined;
}

export interface WorkflowInstanceInfo {
  readonly id: string;
  readonly workflow: string;
  readonly version: number;
  readonly status: WorkflowStatus;
  readonly input: unknown;
  readonly output: unknown;
  readonly error: SerializedError | undefined;
  readonly customStatus: unknown;
  readonly parentId: string | undefined;
  readonly parentClose: ParentClosePolicy | undefined;
  readonly priority: number | undefined;
  readonly concurrencyKey: string | undefined;
  readonly rateLimitKey: string | undefined;
  readonly scheduleId: string | undefined;
  readonly executions: number;
  readonly deadlineAt: Date | undefined;
  /** When it can run next (a timer, a retry's backoff), while it waits. */
  readonly availableAt: Date | undefined;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly startedAt: Date | undefined;
  readonly finishedAt: Date | undefined;
  readonly journal?: JournalEntryInfo[];
  readonly children?: WorkflowInstanceInfo[];
}

export interface WorkflowListQuery {
  workflow?: string;
  status?: WorkflowStatus | WorkflowStatus[];
  version?: number;
  parentId?: string;
  /** Page size. Default 50, at most 500. */
  limit?: number;
  /** `nextCursor` of the previous page. */
  cursor?: string;
}

export interface WorkflowListPage {
  readonly items: WorkflowInstanceInfo[];
  readonly nextCursor: string | undefined;
}

export interface PurgeOptions {
  /** Finished instances (and their journals and signals) older than this. */
  olderThan: Duration | Date;
  /** Only these final statuses. Default all four. */
  status?: WorkflowStatus | WorkflowStatus[];
}

export interface PurgeResult {
  readonly instances: number;
  readonly signals: number;
  readonly rateLimits: number;
  /** Lock rows (per workflow and key, per signal key) nobody held; recreated on demand. */
  readonly locks: number;
}
