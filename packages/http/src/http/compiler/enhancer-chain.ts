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

    if (result instanceof Promise) {
      return result.then((ok) => {
        if (!ok) throw new ForbiddenException();

        return runGuards(guards, i + 1, ctx, next, client);
      });
    }

    if (!result) throw new ForbiddenException();
  }

  return next(ctx);
}
