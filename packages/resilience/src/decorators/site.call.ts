import { Context } from '@bunavel/http';
import { invoke } from '../attempt-context';
import { toHttpException } from '../errors';
import type { AttemptContext } from '../interfaces/attempt-context.interface';
import type { Site } from '../interfaces/site.interface';
import { SAFE_METHODS } from '../resilience.constants';
import type { FallbackFn } from '../resilience.types';
import { runStages } from '../stages/retry.stage';
import { hasStages } from '../utils/has-stages';
import { shouldFallBack } from '../utils/should-fall-back';
import { serviceFor } from './site.registry';
import { buildSite, classFor, resolveSite } from './site.resolver';

// ------------------------------------------------------------- nested calls

/*
 * An override that calls `super.method()` enters a second wrapper for the same key. Both
 * resolve the same class-level layer, so a class @Retry would multiply (3 x 3 runs) and a
 * class breaker would record each call twice. Calls through a layered wrapper are tracked on
 * a stack while the method runs synchronously, so a super call made before the override's
 * first await (`return super.x(ctx)`) skips the class layer. One made after an await isn't
 * seen: without AsyncLocalStorage nothing ties it to the outer call.
 */
type Entry = { self: object; key: string | symbol };
const syncStack: Entry[] = [];

function isNested(self: object, key: string | symbol): boolean {
  for (const e of syncStack) if (e.self === self && e.key === key) return true;
  return false;
}

function tracked(entry: Entry, fn: () => unknown): unknown {
  syncStack.push(entry);
  try {
    return fn();
  } finally {
    syncStack.pop();
  }
}

/** The handler read the raw body (`ctx.req.json()`), not through ctx.readBody()/formData(). */
function rawBodyConsumed(ctx: Context): boolean {
  return ctx.req.bodyUsed && !ctx.bodyCached;
}

export function call(site: Site, self: object, args: unknown[]): unknown {
  const svc = serviceFor(self);
  const ctor = classFor(site, (self as { constructor: Function }).constructor);
  let r = resolveSite(site, svc, ctor);
  const first = args[0];
  if (r.layered && syncStack.length > 0 && isNested(self, site.key)) {
    r = r.nested ??= buildSite(site, svc, ctor, true);
    // Nothing of its own: run inside the outer call's attempt.
    if (r.empty) return site.original.apply(self, args);
  }
  const method = site.original;
  // Only classes with a class-level layer track calls (see isNested).
  const entry: Entry | undefined = r.layered ? { self, key: site.key } : undefined;
  const apply = (a: unknown[]) =>
    entry ? tracked(entry, () => method.apply(self, a)) : method.apply(self, a);

  let retry: boolean;
  let parent: AbortSignal | undefined;
  let signalAt = -1;
  if (r.kind === 'http' && first instanceof Context) {
    parent = first.signal;
    retry = r.idempotent || SAFE_METHODS.has(first.req.method);
  } else if (r.kind === 'ws') {
    retry = r.retryFromDecorator;
  } else if (r.kind === 'queue') {
    retry = r.retryFromDecorator;
    if (args[2] instanceof AbortSignal) signalAt = 2;
  } else {
    retry = true;
    if (args.length > 0 && args[args.length - 1] instanceof AbortSignal) signalAt = args.length - 1;
  }
  if (signalAt !== -1) parent = args[signalAt] as AbortSignal;
  const stages = retry ? r.withRetry : r.withoutRetry;
  if (r.empty || (!r.fallback && !hasStages(stages))) {
    // Nothing to apply (e.g. @Timeout(false) under a class-level @Timeout, or a POST route's
    // skipped @Retry): call it as is, still as attempt 1 with the caller's signal.
    return invoke(() => apply(args), {
      signal: parent ?? NEVER,
      attempt: 1,
      source: r.source,
    });
  }
  const run = (attempt: AttemptContext) => {
    if (signalAt === -1 || attempt.signal === parent) return apply(args);
    // The caller's signal slot gets the attempt's signal (it follows the caller's too).
    const copy = args.slice();
    copy[signalAt] = attempt.signal;
    return apply(copy);
  };

  // A retried route handler must read the body through ctx.readBody()/formData() (cached);
  // one that read ctx.req itself would fail with "Body already used", so keep its own error.
  // Only the handler's own read counts: a guard may have read ctx.req before (a webhook
  // signature check), and the handler doesn't need the body again.
  const canRetry =
    stages.retry && r.kind === 'http' && first instanceof Context && !rawBodyConsumed(first)
      ? () => {
          if (!rawBodyConsumed(first)) return true;
          if (!site.warnedBody) {
            site.warnedBody = true;
            svc.options.logger?.warn(
              `${r.source} read the request body from ctx.req, so it can't be retried: ` +
                'read it with ctx.readBody() or ctx.formData()',
            );
          }
          return false;
        }
      : undefined;
  let out = runStages(stages, svc.hooks, run, parent, r.source, canRetry);
  const fallback = r.fallback;
  if (fallback) {
    out = out.catch((error: unknown) => {
      if (!shouldFallBack(error, fallback.handleIf, parent)) throw error;
      svc.hooks.emit({ type: 'fallback', policy: stages.label, source: r.source, error });
      const fn =
        typeof fallback.target === 'function'
          ? fallback.target
          : ((self as Record<string | symbol, unknown>)[fallback.target] as FallbackFn);
      return Reflect.apply(fn, self, [error, ...args]);
    });
  }
  if (r.kind === 'ws' && svc.options.mapErrors) {
    // Gateways answer HttpExceptions with an `exception` event (not a logged 500).
    out = out.catch((error: unknown) => {
      throw toHttpException(error) ?? error;
    });
  }
  return out;
}

const NEVER = new AbortController().signal;
