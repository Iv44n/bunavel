import type { StandardSchemaV1 } from '@bunavel/core';
import { nextOf } from '@bunavel/core/internal';
import { validationMessage } from '../../http/exceptions/validation-messages';
import { ValidationException } from '../../http/exceptions/validation.exception';
import type { WsContext } from '../context/ws-context';
import { WsException } from '../exceptions/ws.exception';
import { createWsErrorHandler } from './error-handler';
import type { CompiledMessage, CompileMessageInput, WsGuard, WsStep } from './pipeline.types';
import { createReplier } from './reply';

export const FORBIDDEN_MESSAGE = 'Forbidden resource';

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { then?: unknown }).then === 'function';

function unwrap(result: StandardSchemaV1.Result<unknown>): unknown {
  if (result.issues) {
    throw new ValidationException(
      result.issues.map((issue) => ({
        in: 'body' as const,
        path: (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.'),
        message: validationMessage(issue, 'body'),
      })),
    );
  }

  return result.value;
}

/** Validates `ctx.data` (replacing it with the parsed value) before `next`. */
function withValidation(schema: StandardSchemaV1, next: WsStep, client: boolean): WsStep {
  return (ctx) => {
    ctx._checkpoint(client);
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

/** Guards in order; a false one denies with WsException('Forbidden resource'). */
function runGuards(
  guards: WsGuard[],
  start: number,
  ctx: WsContext,
  next: WsStep,
  client: boolean,
): unknown {
  for (let i = start; i < guards.length; i++) {
    ctx._checkpoint(client);
    const result = guards[i]!.canActivate(ctx);

    if (result instanceof Promise) {
      return result.then((ok) => {
        if (!ok) throw new WsException(FORBIDDEN_MESSAGE);

        return runGuards(guards, i + 1, ctx, next, client);
      });
    }

    if (!result) throw new WsException(FORBIDDEN_MESSAGE);
  }

  return next(ctx);
}

/**
 * Builds one function per handler at startup, in the order HTTP routes use: guards →
 * interceptors → validation → handler; filters on errors. Stages a handler doesn't use are
 * absent, so a handler with none is called directly, and a synchronous one replies without
 * allocating a Promise.
 */
export function compileMessage(input: CompileMessageInput): CompiledMessage {
  const { guards, interceptors, schema, report } = input;
  // The connection closing stops a message at these checkpoints only under @CancelOnDisconnect().
  const client = input.cancelOnDisconnect === true;
  let run: WsStep = input.handler;

  // Checkpoints before each stage and the handler: an aborted message stops there.
  if (guards.length > 0 || interceptors.length > 0 || schema) {
    const handler = run;

    run = (ctx) => {
      ctx._checkpoint(client);

      return handler(ctx);
    };
  }

  if (schema) run = withValidation(schema, run, client);

  for (let i = interceptors.length - 1; i >= 0; i--) {
    const interceptor = interceptors[i]!;
    const inner = run;
    const watchClose = i === 0 && client;

    run = (ctx) => {
      ctx._checkpoint(client);

      return interceptor.intercept(ctx, nextOf(ctx, inner, watchClose, report));
    };
  }

  if (guards.length > 0) {
    const inner = run;

    run = (ctx) => runGuards(guards, 0, ctx, inner, client);
  }

  const handleError = createWsErrorHandler(input.filters, report);
  const { reply, settle } = createReplier(handleError, report);
  const pipeline = run;

  return {
    info: input.info,
    scoped: input.scoped,
    dispatch(ctx) {
      // A scoped message counts as running before it starts: one that closes its own
      // connection before its first await still holds the connection's scope.
      let done: (() => void) | undefined;

      if (ctx._scope) ctx.client._track(ctx, new Promise<void>((resolve) => (done = resolve)));

      let work: Promise<unknown> | undefined;

      try {
        const out = pipeline(ctx);

        work = isThenable(out)
          ? Promise.resolve(out).then(
              (value) => reply(ctx, value),
              (error: unknown) => settle(ctx, handleError(error, ctx)),
            )
          : reply(ctx, out);
      } catch (error) {
        work = settle(ctx, handleError(error, ctx));
      }

      // The connection's scope outlives its close until the message's work settles.
      if (done) {
        if (work === undefined) done();
        else work.then(done, done);
      }
    },
  };
}
