import type { StandardSchemaV1 } from '@bunavel/core';
import type { Step } from '../compiler/compiler.types';
import { BodyConsumedError, type Context } from '../context';
import { UnsupportedMediaTypeException } from '../exceptions/http-exceptions';
import { HttpException } from '../exceptions/http.exception';
import { validationMessage } from '../exceptions/validation-messages';
import { ValidationException, type ValidationIssue } from '../exceptions/validation.exception';
import type { RouteSchemas } from '../interfaces/route-schemas.interface';
import { extractUpload, isMultipart, malformedMultipart } from '../upload/extract-upload';

// ---------------------------------------------------------------- validation

type Where = ValidationIssue['in'];

function validate(schema: StandardSchemaV1, value: unknown, where: Where): unknown {
  const result = schema['~standard'].validate(value);

  if (result instanceof Promise) return result.then((r) => unwrap(r, where));

  return unwrap(result, where);
}

function unwrap(result: StandardSchemaV1.Result<unknown>, where: Where): unknown {
  if (result.issues) {
    throw new ValidationException(
      result.issues.map((issue) => ({
        in: where,
        path: (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p)).join('.'),
        message: validationMessage(issue, where),
      })),
    );
  }

  return result.value;
}

const then = (value: unknown, fn: (v: unknown) => unknown): unknown =>
  value instanceof Promise ? value.then(fn) : fn(value);

/**
 * No body to parse: a JSON (or untyped) request without bytes. An empty form is still `{}` and
 * empty text `''`. Bun reports `content-length: 0` for an empty request it received; a Request
 * built in-process (app.handle()) has no content-length, and its body is then null when it has
 * none. `req.body` is read only then, so a received body keeps Bun's direct json()/text() reads.
 */
function hasNoBody(req: Request): boolean {
  const type = req.headers.get('content-type');

  if (type !== null && !type.includes('json')) return false;

  const length = req.headers.get('content-length');

  return length === '0' || (length === null && req.body === null);
}

const topKey = (issue: StandardSchemaV1.Issue): PropertyKey | undefined => {
  const key = issue.path?.[0];

  return typeof key === 'object' ? key.key : key;
};

/**
 * Validates multipart text fields. A field sent once arrives as a string even when the schema
 * wants an array (`tags=a` for `z.array(z.string())`): when validation fails on such fields,
 * it's retried with them wrapped in arrays, and the original issues stand if that fails too.
 * Works with any Standard Schema library; costs nothing when the first validation passes.
 */
function validateFields(schema: StandardSchemaV1, fields: Record<string, unknown>): unknown {
  return then(schema['~standard'].validate(fields), (value) => {
    const first = value as StandardSchemaV1.Result<unknown>;

    if (!first.issues) return first.value;

    const keys = new Set<string>();

    for (const issue of first.issues) {
      const name = topKey(issue);

      if (typeof name === 'string' && typeof fields[name] === 'string') keys.add(name);
    }

    if (keys.size === 0) return unwrap(first, 'body');

    const retry: Record<string, unknown> = Object.assign(Object.create(null), fields);

    for (const key of keys) retry[key] = [fields[key]];

    return then(schema['~standard'].validate(retry), (second) => {
      const r = second as StandardSchemaV1.Result<unknown>;

      if (!r.issues) return r.value;

      // Report the retry's issues, except that a field still failing once wrapped keeps its
      // original (unwrapped) issue, so messages describe what the client actually sent.
      const stillFailing = new Set<PropertyKey | undefined>(r.issues.map(topKey));
      const issues = [
        ...first.issues.filter((i) => keys.has(String(topKey(i))) && stillFailing.has(topKey(i))),
        ...r.issues.filter((i) => !keys.has(String(topKey(i)))),
      ];

      return unwrap({ issues }, 'body');
    });
  });
}

export function withValidation(schemas: RouteSchemas, next: Step): Step {
  const { params, query, headers, body, files } = schemas;
  // Each stage is only included when its schema exists.
  const stages: Array<(ctx: Context) => unknown> = [];

  if (params)
    stages.push((ctx) =>
      then(validate(params, ctx.req.params, 'params'), (v) => (ctx._params = v)),
    );

  if (query)
    stages.push((ctx) => then(validate(query, ctx.query, 'query'), (v) => (ctx._query = v)));

  if (headers)
    stages.push((ctx) =>
      then(validate(headers, Object.fromEntries(ctx.headers), 'headers'), () => undefined),
    );

  if (files) {
    stages.push((ctx) => {
      if (!isMultipart(ctx.req))
        throw new UnsupportedMediaTypeException('Expected a multipart/form-data body');

      return ctx
        .formData()
        .catch((error: unknown) => {
          // A body over the route's limit keeps its 413, and a consumed body its 500.
          throw error instanceof HttpException || error instanceof BodyConsumedError
            ? error
            : malformedMultipart();
        })
        .then((form) => {
          const upload = extractUpload(form, files);

          ctx.files = upload.files;
          // The text fields are the body, validated next when the route has a body schema.
          ctx.body = upload.fields;
        });
    });
  }

  if (body && files) {
    stages.push((ctx) =>
      then(validateFields(body, ctx.body as Record<string, unknown>), (v) => (ctx.body = v)),
    );
  } else if (body) {
    stages.push((ctx) =>
      // A JSON or untyped request without a body validates `undefined`: `.default()` applies.
      hasNoBody(ctx.req)
        ? then(validate(body, undefined, 'body'), (v) => (ctx.body = v))
        : // readBody() already answers 400 for a malformed body and keeps 413/500 as they are.
          ctx
            .readBody()
            .then((raw) => validate(body, raw, 'body'))
            .then((v) => (ctx.body = v)),
    );
  }

  const runFrom = (i: number, ctx: Context): unknown => {
    for (; i < stages.length; i++) {
      const r = stages[i]!(ctx);

      if (r instanceof Promise) {
        const nextIndex = i + 1;

        return r.then(() => runFrom(nextIndex, ctx));
      }
    }

    return next(ctx);
  };

  return (ctx) => runFrom(0, ctx);
}
