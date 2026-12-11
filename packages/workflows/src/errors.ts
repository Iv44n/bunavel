import type { SerializedError, WorkflowStatus } from './workflows.types';

/** Base class of every error this package throws. None carries an HTTP status. */
export class WorkflowError extends Error {
  override name = 'WorkflowError';
}

/** An Error rebuilt from the journal (its name, message and stack as they were recorded). */
export function restoreError(serialized: SerializedError): Error {
  const error = new Error(serialized.message, {
    cause: serialized.cause ? restoreError(serialized.cause) : undefined,
  });

  error.name = serialized.name;

  if (serialized.stack) error.stack = serialized.stack;

  return error;
}

/** `start()` with an id in use by an instance with another workflow or input. */
export class WorkflowIdConflictError extends WorkflowError {
  override name = 'WorkflowIdConflictError';
  constructor(readonly id: string) {
    super(`a workflow instance with id "${id}" already exists with another workflow or input`);
  }
}

export class WorkflowNotFoundError extends WorkflowError {
  override name = 'WorkflowNotFoundError';
  constructor(readonly id: string) {
    super(`no workflow instance with id "${id}"`);
  }
}

/** No `@Workflow` with this name (or version) is registered in this process. */
export class UnknownWorkflowError extends WorkflowError {
  override name = 'UnknownWorkflowError';
}

/** An action the instance's status doesn't allow (cancel a finished one, retry a running one). */
export class WorkflowStateError extends WorkflowError {
  override name = 'WorkflowStateError';
  constructor(
    readonly id: string,
    readonly status: WorkflowStatus,
    action: string,
  ) {
    super(`can't ${action} workflow instance "${id}": it is ${status}`);
  }
}

/** `result()` / `startAndWait()` of an instance that ended without completing. */
export class WorkflowFailedError extends WorkflowError {
  override name = 'WorkflowFailedError';
  constructor(
    readonly id: string,
    readonly status: WorkflowStatus,
    readonly error: SerializedError | undefined,
  ) {
    super(`workflow instance "${id}" ended ${status}${error ? `: ${error.message}` : ''}`, {
      cause: error ? restoreError(error) : undefined,
    });
  }
}

/** `result()` waited longer than its `timeout`; the instance keeps running. */
export class WorkflowResultTimeoutError extends WorkflowError {
  override name = 'WorkflowResultTimeoutError';
  constructor(
    readonly id: string,
    timeoutMs: number,
  ) {
    super(`workflow instance "${id}" did not finish within ${timeoutMs}ms (it is still running)`);
  }
}

/** The instance ran past its `timeout`: it fails (after compensations) with this error. */
export class WorkflowTimeoutError extends WorkflowError {
  override name = 'WorkflowTimeoutError';
}

/** Why a cancelled instance's compensations ran. */
export class WorkflowCancelledError extends WorkflowError {
  override name = 'WorkflowCancelledError';
}

/**
 * A replay reached a durable operation that doesn't match the journal (a step renamed,
 * removed or reordered without a new `version`). The instance fails before any new step runs.
 */
export class WorkflowNonDeterminismError extends WorkflowError {
  override name = 'WorkflowNonDeterminismError';
}

/** The workflow's code used the context wrongly (a duplicate step name, `ctx` inside a step). */
export class WorkflowDefinitionError extends WorkflowError {
  override name = 'WorkflowDefinitionError';
}

/** Thrown by `ctx.fail()`: fails the instance, after its compensations. */
export class WorkflowFailure extends WorkflowError {
  override name = 'WorkflowFailure';
}

/** Throw from a step (or a compensation) to fail it now, without retries. */
export class NonRetryableStepError extends WorkflowError {
  override name = 'NonRetryableStepError';
}

/** What `ctx.step()` rejects with once a step gives up; `cause` is its last error. */
export class StepFailedError extends WorkflowError {
  override name = 'StepFailedError';
  constructor(
    readonly step: string,
    readonly attempts: number,
    readonly lastError: SerializedError,
  ) {
    super(`step "${step}" failed after ${attempts} attempt(s): ${lastError.message}`, {
      cause: restoreError(lastError),
    });
  }
}

/** A step attempt ran past its `timeout` (counts as a failed attempt). */
export class StepTimeoutError extends WorkflowError {
  override name = 'StepTimeoutError';
}

/** A step attempt didn't call `heartbeat()` within `heartbeatTimeout` (a failed attempt). */
export class StepHeartbeatTimeoutError extends WorkflowError {
  override name = 'StepHeartbeatTimeoutError';
}

/** A child awaited with `executeChild()` or `handle.result()` didn't complete. */
export class ChildWorkflowFailedError extends WorkflowError {
  override name = 'ChildWorkflowFailedError';
  constructor(
    readonly childId: string,
    readonly status: WorkflowStatus,
    readonly error: SerializedError | undefined,
  ) {
    super(
      `child workflow "${childId}" ended ${status}${error ? `: ${error.message}` : ''}`,
      error ? { cause: restoreError(error) } : undefined,
    );
  }
}

/** A compensation gave up: the instance ends `compensation_failed`. */
export class CompensationFailedError extends WorkflowError {
  override name = 'CompensationFailedError';
  constructor(
    readonly step: string,
    readonly lastError: SerializedError,
    readonly original: SerializedError | undefined,
  ) {
    super(`compensating step "${step}" failed: ${lastError.message}`, {
      cause: restoreError(lastError),
    });
  }
}

const GOT = {
  connection: 'got a connection or pool, which would commit on its own',
  manager: 'got a database, client or entity manager outside a transaction',
  unknown:
    'got something that is neither a Bun.sql transaction nor a Drizzle, Prisma or TypeORM transaction',
  memory: 'the in-memory store keeps its state apart from your database',
} as const;

/** `start()`/`signal()` with `transaction` got something that isn't an open transaction. */
export class WorkflowTransactionRequiredError extends WorkflowError {
  override name = 'WorkflowTransactionRequiredError';
  constructor(where: string, got: keyof typeof GOT) {
    super(
      `${where}: transaction must be an open transaction (sql.begin()'s handle, or a Drizzle, Prisma or TypeORM transaction) on the store's database; ${GOT[got]}`,
    );
  }
}

/** The workflow tables are missing or behind (with `migrate: false`), or migrating failed. */
export class WorkflowSchemaError extends WorkflowError {
  override name = 'WorkflowSchemaError';
}
