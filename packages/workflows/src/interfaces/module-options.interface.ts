import type { SQL } from 'bun';
import type { ModuleImport, Token } from '@bunavel/core';
import type { Duration } from '../workflows.types';
import type { WorkflowClock } from './clock.interface';
import type { WorkflowEvent, WorkflowInstrumentation } from './events.interface';
import type { WorkflowRetryOptions } from './step-options.interface';
import type { WorkflowLogger } from './workflow-logger.interface';

export interface WorkflowWorkerOptions {
  /**
   * Start the background loop at bootstrap. Default true; false leaves this worker to `drain()`
   * and `start()` (tests). `worker: false` is the same with every default.
   */
  autoStart?: boolean;
  /** Executions running at once in this process. Default 10. */
  concurrency?: number;
  /** How long a claim holds an instance; renewed every third of it. Default `'30s'`. */
  leaseDuration?: Duration;
  /** How often an idle worker looks for due instances. Default `'1s'`. */
  pollInterval?: Duration;
  /** On shutdown: how long running executions get after their steps are aborted. Default `'10s'`. */
  shutdownTimeout?: Duration;
  /** Postgres: wake on `LISTEN` when an instance or signal commits. Default true. */
  listen?: boolean;
}

export interface SqlWorkflowStoreOptions {
  /** A Bun SQL client. Default: SqlModule's connection (`connection` names one), else Bun's `sql`. */
  sql?: SQL;
  connection?: string;
  /** Table name prefix. Default `'bunavel_workflow_'` (`bunavel_workflow_instances`, `bunavel_workflow_journal`...). */
  tablePrefix?: string;
  /** Postgres: the schema the tables live in. Default: the search path's. */
  schema?: string;
  /**
   * Apply migrations at boot. Default true unless NODE_ENV=production; otherwise boot checks
   * the schema is current. Production schemas come from `SqlWorkflowStore.migrationSql()`.
   */
  migrate?: boolean;
}

export interface WorkflowsModuleOptions {
  /**
   * Where instances, journals, signals and schedules live: your database through Bun.sql
   * (`{}` uses SqlModule's connection), or `'memory'` (a private in-memory SQLite database:
   * dev and tests). Default `'memory'`, which production refuses unless `allowInMemoryStorage`.
   */
  store?: SqlWorkflowStoreOptions | 'memory';
  allowInMemoryStorage?: boolean;
  /** This process's worker, or `false` for an API-only process (it still starts and signals). */
  worker?: WorkflowWorkerOptions | false;
  /** Default step retries. Default 3 attempts, 1s doubling to 5m. */
  retry?: WorkflowRetryOptions;
  clock?: WorkflowClock;
  logger?: WorkflowLogger;
  onEvent?: (event: WorkflowEvent) => void;
  instrumentation?: WorkflowInstrumentation;
}

export interface WorkflowsModuleAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => WorkflowsModuleOptions | Promise<WorkflowsModuleOptions>;
}
