import { systemClock } from '../clock/manual-workflow-clock';
import type { WorkflowsModuleOptions } from '../interfaces/module-options.interface';
import type { ResolvedWorkflowsOptions } from '../interfaces/resolved-options.interface';
import { defaultLogger, MAX_TIMER_MS } from '../workflows.constants';
import { resolveRetry } from './retry';
import { toCount, toMs } from './to-ms';

/** Validate the options and apply defaults, so a bad option fails where forRoot() is called. */
export function resolveOptions(options: WorkflowsModuleOptions): ResolvedWorkflowsOptions {
  if (typeof options !== 'object' || options === null)
    throw new TypeError('WorkflowsModule: options must be an object');

  const store = options.store ?? 'memory';

  if (store !== 'memory' && (typeof store !== 'object' || store === null))
    throw new TypeError(
      "WorkflowsModule: store must be 'memory' or SQL store options ({ sql?, connection?, ... })",
    );

  if (store === 'memory' && process.env.NODE_ENV === 'production' && !options.allowInMemoryStorage)
    throw new Error(
      "WorkflowsModule: no store in production: state would be lost on restart. Set store (e.g. { connection: 'main' }), or allowInMemoryStorage: true",
    );

  const w = options.worker === false ? undefined : (options.worker ?? {});
  const leaseDuration = toMs(w?.leaseDuration ?? '30s', 'WorkflowsModule worker.leaseDuration');
  const pollInterval = toMs(w?.pollInterval ?? '1s', 'WorkflowsModule worker.pollInterval');

  if (leaseDuration > MAX_TIMER_MS || pollInterval > MAX_TIMER_MS)
    throw new RangeError(
      'WorkflowsModule: worker.leaseDuration and pollInterval must be at most 2^31-1 ms',
    );

  const clock = options.clock ?? systemClock;

  if (typeof clock?.now !== 'function')
    throw new TypeError('WorkflowsModule: clock must have now()');

  for (const key of ['onEvent'] as const)
    if (options[key] !== undefined && typeof options[key] !== 'function')
      throw new TypeError(`WorkflowsModule: ${key} must be a function`);

  return Object.freeze({
    store,
    worker: Object.freeze({
      enabled: options.worker !== false && w?.autoStart !== false,
      concurrency: toCount(w?.concurrency, 'WorkflowsModule worker.concurrency', 10),
      leaseDuration,
      pollInterval,
      shutdownTimeout: toMs(
        w?.shutdownTimeout ?? '10s',
        'WorkflowsModule worker.shutdownTimeout',
        true,
      ),
      listen: w?.listen ?? true,
    }),
    retry: resolveRetry(options.retry, undefined, 'WorkflowsModule retry'),
    clock,
    logger: options.logger ?? defaultLogger,
    onEvent: options.onEvent,
    instrumentation: options.instrumentation,
  });
}
