/** Milliseconds, or a string such as `'500ms'`, `'30s'`, `'5m'`, `'1h'`, `'7d'`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`;

/**
 * Where an instance is: `pending` (never run), `running` (leased, or due to run again),
 * `suspended` (waiting on a timer, a signal, a child or a retry's backoff), `compensating`
 * (undoing completed steps), and the final `completed`, `failed`, `cancelled` and
 * `compensation_failed` (an undo gave up; retry it or finish it by hand).
 */
export type WorkflowStatus =
  | 'pending'
  | 'running'
  | 'suspended'
  | 'compensating'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'compensation_failed';

/** What happens to an unfinished child when its parent ends. Default `'cancel'`. */
export type ParentClosePolicy = 'cancel' | 'terminate' | 'abandon';

/** The databases the SQL store runs on, as Bun.sql names its adapters. */
export type WorkflowDialectName = 'postgres' | 'mysql' | 'sqlite';

/** An error as the journal keeps it. */
export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
  /** The `cause`, serialized the same way, when there is one. */
  cause?: SerializedError;
  /** A `CompensationFailedError`'s: the failure (or cancel) that started the compensations. */
  original?: SerializedError;
}
