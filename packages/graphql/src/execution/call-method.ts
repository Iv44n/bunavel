import type { StandardSchemaV1 } from '@bunavel/core';
import {
  type Binding,
  handlerMarksWanted,
  isThenable,
  markHandler,
  scopeOf,
} from '@bunavel/core/internal';
import { ValidationException } from '@bunavel/http';
import { validationMessage } from '@bunavel/http/internal';
import type { ParamDef } from '../interfaces/resolver-options.interface';
import type { GqlStep } from './compile-resolver';
import type { GqlExecutionContext } from './gql-execution-context';

type Instance = Record<string, unknown>;
type ParamFn = (ctx: GqlExecutionContext) => unknown;

function unwrap(result: StandardSchemaV1.Result<unknown>, prefix: string | undefined): unknown {
  if (result.issues) {
    throw new ValidationException(
      result.issues.map((issue) => {
        const path = (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p));

        if (prefix !== undefined) path.unshift(prefix);

        return {
          in: 'args' as const,
          path: path.join('.'),
          message: validationMessage(issue, 'args'),
        };
      }),
    );
  }

  return result.value;
}

function validator(schema: StandardSchemaV1, prefix: string | undefined) {
  return (value: unknown): unknown => {
    const result = schema['~standard'].validate(value);

    return isThenable(result)
      ? Promise.resolve(result).then((r) => unwrap(r, prefix))
      : unwrap(result, prefix);
  };
}

function paramFn(p: ParamDef): ParamFn {
  switch (p.kind) {
    case 'parent':
      return (ctx) => ctx.parent;
    case 'info':
      return (ctx) => ctx.info;

    case 'context': {
      const key = p.key;

      return key === undefined
        ? (ctx) => ctx.context
        : (ctx) => (ctx.context as unknown as Record<string, unknown>)[key];
    }

    case 'args': {
      const name = p.name;
      const read: ParamFn =
        name === undefined ? (ctx) => ({ ...ctx.args }) : (ctx) => ctx.args[name];
      const schema = p.options.schema;

      if (!schema) return read;

      const validate = validator(schema, name);

      return (ctx) => validate(read(ctx));
    }
  }
}

/**
 * Calls `cls.key` with its declared parameters (validating @Args schemas first), or with the
 * GqlExecutionContext when it declares none. A request-scoped resolver is looked up in the
 * request's scope on each call.
 */
export function callMethod(
  cls: Function,
  key: string,
  binding: Binding<Instance>,
  params: ParamDef[],
): GqlStep {
  const shape = (binding.scoped ? cls.prototype : binding.instance) as Instance;

  if (typeof shape[key] !== 'function') throw new Error(`${cls.name}.${key} is not a method`);

  const instanceOf: (ctx: GqlExecutionContext) => Instance = binding.scoped
    ? (ctx) => binding.get(scopeOf(ctx))
    : () => binding.instance;
  // Once a resilient method exists, the resolver call is marked (see markHandler).
  const marked = handlerMarksWanted();

  const invoke = (ctx: GqlExecutionContext, values: unknown[]): unknown => {
    const instance = instanceOf(ctx);
    const fn = instance[key] as (...args: unknown[]) => unknown;

    if (marked) markHandler(ctx, instance, key);

    return fn.apply(instance, values);
  };

  if (params.length === 0) return (ctx) => invoke(ctx, [ctx]);

  const fns = params.map(paramFn);

  return (ctx) => {
    const values = fns.map((fn) => fn(ctx));

    // Any thenable (a lazy query builder, another library's promise), not only native ones.
    return values.some(isThenable)
      ? Promise.all(values).then((resolved) => invoke(ctx, resolved))
      : invoke(ctx, values);
  };
}
