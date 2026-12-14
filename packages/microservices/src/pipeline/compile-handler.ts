import type { StandardSchemaV1 } from '@bunavel/core';
import { nextOf, isThenable } from '@bunavel/core/internal';
import { validationMessage } from '@bunavel/http/internal';
import type { RpcContext } from '../context/rpc.context';
import { RpcException, RpcValidationException } from '../exceptions/rpc.exception';
import { FORBIDDEN_MESSAGE } from '../microservices.constants';
import { createErrorHandler } from './error-handler';
import { withPreRequestHooks } from './pre-request-hooks';
import type {
  CompiledHandler,
  CompileHandlerInput,
  Outcome,
  RpcGuard,
  RpcStep,
} from './pipeline.types';

function unwrap(result: StandardSchemaV1.Result<unknown>): unknown {
  if (result.issues) {
    throw new RpcValidationException(
      result.issues.map((issue) => ({
        path: (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.'),
        message: validationMessage(issue, 'data'),
      })),
    );
  }

  return result.value;
}

/** Validates `ctx.data` (replacing it with the parsed value) before `next`. */
function withValidation(schema: StandardSchemaV1, next: RpcStep): RpcStep {
  return (ctx) => {
    ctx.throwIfAborted();
    const result = schema['~standard'].validate(ctx.data);

    if (result instanceof Promise) {
      return result.then((r) => {
        ctx.data = unwrap(r);

        return next(ctx);
      });
    }

    ctx.data = unwrap(result);

    return next(ctx);
  };
}

/** Guards in order; a false one denies with RpcException('Forbidden resource'). */
function runGuards(guards: RpcGuard[], start: number, ctx: RpcContext, next: RpcStep): unknown {
  for (let i = start; i < guards.length; i++) {
    ctx.throwIfAborted();
    const result = guards[i]!.canActivate(ctx);

    // Any thenable is awaited: as a value it would be truthy and let the call through.
    if (isThenable(result)) {
      return Promise.resolve(result).then((ok) => {
        if (!ok) throw new RpcException(FORBIDDEN_MESSAGE);

        return runGuards(guards, i + 1, ctx, next);
      });
    }

    if (!result) throw new RpcException(FORBIDDEN_MESSAGE);
  }

  return next(ctx);
}

const ok = (value: unknown): Outcome => ({ ok: true, value });
const markRejected = (outcome: Outcome): Outcome => ({ ...outcome, rejected: true });

/**
 * Builds one function per handler at startup: the server's pre-request hooks, then the order
 * HTTP routes use: guards → interceptors → payload validation → handler. Stages a handler
 * doesn't use are absent.
 */
export function compileHandler(input: CompileHandlerInput): CompiledHandler {
  const { guards, interceptors } = input;
  const method = input.handler;

  // Checkpoints before each stage and the handler: an aborted call stops there.
  let run: RpcStep = (ctx) => {
    ctx.throwIfAborted();
    ctx._invoked = true;

    return method(ctx);
  };

  if (input.schema) run = withValidation(input.schema, run);

  // An error from work an abort left running: an RpcException is an answer nobody waits for
  // any more, not a bug.
  const onLate = (error: unknown, ctx: RpcContext) => {
    if (!(error instanceof RpcException)) input.onUnhandled(error, ctx);
  };

  for (let i = interceptors.length - 1; i >= 0; i--) {
    const interceptor = interceptors[i]!;
    const inner = run;
    const watchCancel = i === 0 && input.cancelOnDisconnect === true;

    run = (ctx) => {
      ctx.throwIfAborted();

      return interceptor.intercept(ctx, nextOf(ctx, inner, watchCancel, onLate));
    };
  }

  if (guards.length > 0) {
    const inner = run;

    run = (ctx) => runGuards(guards, 0, ctx, inner);
  }

  // The server's pre-request hooks, outermost: before guards.
  if (input.preRequestHooks) run = withPreRequestHooks(input.preRequestHooks, run);

  const handleError = createErrorHandler(input.filters, input.onUnhandled, input.kind, input.warn);

  // An error before the handler method ran is a rejection (see Outcome's `rejected`).
  const fail = (error: unknown, ctx: RpcContext): Outcome | Promise<Outcome> => {
    const out = handleError(error, ctx);

    if (ctx._invoked) return out;

    return out instanceof Promise ? out.then(markRejected) : markRejected(out);
  };

  const pipeline = run;

  return {
    info: input.info,
    kind: input.kind,
    scoped: input.scoped,
    handleError,
    run(ctx) {
      try {
        const out = pipeline(ctx);

        if (isThenable(out))
          return Promise.resolve(out).then(ok, (error: unknown) => fail(error, ctx));

        return ok(out);
      } catch (error) {
        return fail(error, ctx);
      }
    },
  };
}
