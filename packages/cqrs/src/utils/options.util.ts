import { DEFAULT_SAGA_QUEUE_WARN_AT, DEFAULT_SHUTDOWN_TIMEOUT } from '../cqrs.constants';
import type { CqrsModuleOptions } from '../interfaces/cqrs-module-options.interface';

/** `forRoot()` numbers, checked, with their defaults. */
export function readOptions(options: CqrsModuleOptions | undefined): {
  shutdownTimeout: number;
  sagaQueueWarnAt: number;
} {
  const shutdownTimeout = options?.shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT;

  if (typeof shutdownTimeout !== 'number' || !(shutdownTimeout >= 0))
    throw new TypeError(
      `CqrsModule: shutdownTimeout must be a number >= 0, got ${String(shutdownTimeout)}`,
    );

  const sagaQueueWarnAt = options?.sagaQueueWarnAt ?? DEFAULT_SAGA_QUEUE_WARN_AT;

  if (typeof sagaQueueWarnAt !== 'number' || !(sagaQueueWarnAt >= 1))
    throw new TypeError(
      `CqrsModule: sagaQueueWarnAt must be a number >= 1, got ${String(sagaQueueWarnAt)}`,
    );

  return { shutdownTimeout, sagaQueueWarnAt };
}
