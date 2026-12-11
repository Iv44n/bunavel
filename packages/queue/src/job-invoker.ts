import { RequestScope } from '@bunavel/core';
import { runOutsideCall } from '@bunavel/core/internal';
import type { Target } from './interfaces/queue-runtime.interface';
import type { Args } from './queue.types';

/**
 * Run a handler on its long-lived instance, or on a new one in a scope of its own. Outside any
 * call: a job added during a request (an in-memory queue runs it in that request's async
 * context) isn't stopped, nor its transactions rolled back, when that request aborts.
 */
export function invoke(target: Target, key: string | symbol, args: Args): Promise<unknown> {
  return runOutsideCall(() => run(target, key, args));
}

async function run(target: Target, key: string | symbol, args: Args): Promise<unknown> {
  if (target.instance) {
    const fn = (target.instance as Record<string | symbol, unknown>)[key] as (
      ...a: Args
    ) => unknown;

    return fn.apply(target.instance, args);
  }

  // One scope per job: REQUEST / JOB_REF is the job, and the scope ends when it settles.
  const scope = new RequestScope(args[0]);

  try {
    const instance = target.mod.resolve(target.cls as never, scope) as Record<
      string | symbol,
      unknown
    >;
    const fn = instance[key] as (...a: Args) => unknown;

    return await fn.apply(instance, args);
  } finally {
    await scope.end();
  }
}
