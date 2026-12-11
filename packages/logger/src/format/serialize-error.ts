import type { Sanitizer } from './sanitize';
import { truncate, put } from './values';

/** An error as logged: stable keys first, then its own fields. */
export interface SerializedError {
  type: string;
  message: string;
  stack?: string;
  code?: unknown;
  cause?: unknown;
  errors?: unknown[];
  [key: string]: unknown;
}

const SKIP = new Set(['name', 'message', 'stack', 'cause', 'errors']);

/**
 * `{ type, message, stack, code, cause, errors }` plus the error's own enumerable fields.
 * Messages and stacks are redacted and truncated; `cause` chains and AggregateError
 * `errors` are followed up to `maxCauses` deep, cycles marked `[Circular]`. A thrown value
 * that isn't an Error is logged as `{ type, message }`.
 */
export function serializeError(err: unknown, s: Sanitizer, stack: unknown[], level = 0): unknown {
  const { limits, redactor } = s.config;
  // Cut first: redaction then runs on a bounded input (a 20 MB message would block for seconds).
  const text = (value: string) =>
    redactor
      ? redactor.cut(value, limits.maxStringLength)
      : truncate(value, limits.maxStringLength);

  if (!(err instanceof Error)) {
    if (err === null || typeof err !== 'object')
      return { type: typeof err, message: text(String(err)) };

    return s.value(err, undefined, level, stack);
  }

  if (stack.includes(err)) return '[Circular]';

  stack.push(err);

  try {
    let type = 'Error';
    let message = '';

    try {
      type = err.name || err.constructor?.name || 'Error';
      message = String(err.message ?? '');
    } catch {}

    const out: SerializedError = { type, message: text(message) };

    try {
      if (typeof err.stack === 'string') out.stack = text(err.stack);
    } catch {}

    for (const key of Object.keys(err)) {
      if (SKIP.has(key)) continue;

      let value: unknown;

      try {
        value = (err as unknown as Record<string, unknown>)[key];
      } catch {
        continue;
      }

      if (value !== undefined) put(out, key, s.field(key, value, undefined, level + 1, stack));
    }

    if (level < limits.maxCauses) {
      let cause: unknown;

      try {
        cause = err.cause;
      } catch {}

      if (cause !== undefined) out.cause = serializeError(cause, s, stack, level + 1);

      let errors: unknown;

      try {
        errors = err instanceof AggregateError ? err.errors : undefined;
      } catch {}

      if (Array.isArray(errors)) {
        const max = limits.maxArrayLength;

        out.errors = errors.slice(0, max).map((e) => serializeError(e, s, stack, level + 1));

        if (errors.length > max) out.errors.push(`… ${errors.length - max} more`);
      }
    } else {
      // Past the depth: only whether there is more, read safely (a getter may throw).
      let more = false;

      try {
        more = err.cause !== undefined;
      } catch {}

      if (more) out.cause = '[cause chain truncated]';
    }

    return out;
  } finally {
    stack.pop();
  }
}

/** The built-in `req` serializer: a Request, a bunavel Context (`ctx.req`), or a plain object. */
export function serializeReq(value: unknown): unknown {
  const req =
    value instanceof Request
      ? value
      : (value as { req?: unknown } | null)?.req instanceof Request
        ? (value as { req: Request }).req
        : undefined;

  if (!req) return value;

  const out: Record<string, unknown> = { method: req.method, url: pathOf(req.url) };
  const headers: Record<string, string> = {};

  req.headers.forEach((v, k) => {
    headers[k] = v;
  });
  out.headers = headers;

  return out;
}

/** The built-in `res` serializer: a Response, or a plain object. */
export function serializeRes(value: unknown): unknown {
  if (!(value instanceof Response)) return value;

  const headers: Record<string, string> = {};

  value.headers.forEach((v, k) => {
    headers[k] = v;
  });

  return { status: value.status, headers };
}

/** The path and query of a URL: the host is the server's own. */
function pathOf(url: string): string {
  const start = url.indexOf('/', url.indexOf('://') + 3);

  return start === -1 ? '/' : url.slice(start);
}
