import { isThenable } from '@bunavel/core/internal';
import type { Context } from '../context';
import { ForbiddenException } from '../exceptions/http-exceptions';
import type { CanActivate } from '../interfaces/can-activate.interface';
import type { Step } from './compiler.types';

export function runGuards(
  guards: CanActivate[],
  start: number,
  ctx: Context,
  next: Step,
  client = false,
): unknown {
  for (let i = start; i < guards.length; i++) {
    // A checkpoint before each guard: an aborted request stops here (see Context._checkpoint).
    ctx._checkpoint(client);
    const result = guards[i]!.canActivate(ctx);

    if (result instanceof Promise) return later(result, guards, i, ctx, next, client);

    // Any other thenable is awaited too: as a value it would be truthy and let the request in.
    if (isThenable(result)) return later(Promise.resolve(result), guards, i, ctx, next, client);

    if (!result) throw new ForbiddenException();
  }

  return next(ctx);
}

/** The rest of the guards once guard `i`'s verdict resolves. */
function later(
  verdict: Promise<unknown>,
  guards: CanActivate[],
  i: number,
  ctx: Context,
  next: Step,
  client: boolean,
): Promise<unknown> {
  return verdict.then((ok) => {
    if (!ok) throw new ForbiddenException();

    return runGuards(guards, i + 1, ctx, next, client);
  });
}
