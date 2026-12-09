import type { WorkflowClock } from '../interfaces/clock.interface';
import type { NewInstance } from '../interfaces/records.interface';
import type { ResolvedWorkflowsOptions } from '../interfaces/resolved-options.interface';
import type { SqlWorkflowStore } from '../store/sql-workflow-store';
import type { WorkflowEvents } from '../workflow-events';
import type { WorkflowRegistry } from '../workflow.registry';

/** @internal What an execution needs from the process it runs in. */
export interface EngineHost {
  readonly store: SqlWorkflowStore;
  readonly clock: WorkflowClock;
  readonly options: ResolvedWorkflowsOptions;
  readonly events: WorkflowEvents;
  readonly registry: WorkflowRegistry;
  /** This process's token (schedule leases); each execution has its own lease token. */
  readonly token: string;
  /** Create a child instance (idempotent by id; a different input throws WorkflowIdConflictError). */
  createChild(row: NewInstance): Promise<void>;
  /** Apply `parentClose` to the unfinished children of an instance that ended. */
  closeChildren(id: string): Promise<void>;
  /** Wake this process's worker: new work is due now, or at `at`. */
  notify(at?: number): void;
  /** Tell local `result()` waiters an instance ended. */
  finished(id: string): void;
}
