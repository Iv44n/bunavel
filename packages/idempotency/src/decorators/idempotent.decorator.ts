import { SetMetadata, UseInterceptors } from '@bunavel/http';
import { IDEMPOTENT } from '../idempotency.constants';
import { IdempotencyInterceptor } from '../idempotency.interceptor';
import type { IdempotentOptions } from '../interfaces/module-options.interface';
import { isThenable } from '@bunavel/core/internal';
import { requestStates } from '../utils/request-state';
import { checkInFlight, checkMs } from '../utils/resolve-options';

type Method = (this: unknown, ...args: unknown[]) => unknown;

/**
 * Makes a route (or every route of a controller) idempotent with the Idempotency-Key header,
 * whatever its method, with the module's options under these:
 *
 *   @Post('/payments')
 *   @Idempotent({ required: true, ttl: hours(24), scope: 'payments' })
 *   pay(ctx: Ctx<'/payments'>) {}
 *
 * A method's options replace its controller's. On a method it also watches the handler
 * itself, so a handler that outlives its response (an inner timeout) is still stored.
 */
export function Idempotent(options: IdempotentOptions = {}) {
  if (options.ttl !== undefined) checkMs(options.ttl, 0, '@Idempotent() ttl');

  if (options.inFlight !== undefined) checkInFlight(options.inFlight, '@Idempotent() inFlight');

  const meta = SetMetadata(IDEMPOTENT, options);
  const use = UseInterceptors(IdempotencyInterceptor);

  return <T>(
    target: T,
    ctx: ClassDecoratorContext | ClassMethodDecoratorContext,
  ): T | undefined => {
    meta(target, ctx);
    use(target, ctx);

    if (ctx.kind !== 'method') return undefined;

    const original = target as unknown as Method;

    const watched = function (this: unknown, ...args: unknown[]): unknown {
      const out = original.apply(this, args);
      const state =
        args[0] === null || typeof args[0] !== 'object' ? undefined : requestStates.get(args[0]);

      if (state?.claim === undefined) return out;

      // Any thenable is watched: one resolved once here, and that promise is what the caller
      // gets, so a lazy thenable (a query builder) never runs twice.
      const promise =
        out instanceof Promise ? out : isThenable(out) ? Promise.resolve(out) : undefined;

      if (promise === undefined) return out;

      const record = { promise, settled: false };

      const done = () => {
        record.settled = true;
      };

      promise.then(done, done);
      state.handler = record;

      return promise;
    };

    Object.defineProperty(watched, 'name', { value: original.name });

    return watched as T;
  };
}
