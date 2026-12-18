/*
 * Errors whose message is never recorded: a database driver's or Redis's, which quote values
 * (`bad JSON path: 'jane@example.com'`, a command's arguments). The client span they end marks
 * them (see endClientFailure()); wherever the same error is recorded again (the span of the
 * call it propagates to, an unhandled-error span, `span.recordException()`), it is described
 * by its type, its frames and the database's code only.
 */

/** Marked errors, with the database's code for each (`42P01`, `WRONGTYPE`), when known. */
const redacted = new WeakMap<object, string | undefined>();

const isObject = (v: unknown): v is object =>
  (typeof v === 'object' && v !== null) || typeof v === 'function';

/** Marks `error`: from now on its message is never recorded, by any tracer in the process. */
export function redactMessage(error: unknown, code: string | undefined): void {
  if (isObject(error)) redacted.set(error, code);
}

/**
 * Whether `error`, or the error it wraps (its `cause`, TypeORM's `driverError`), is marked: a
 * wrapper repeats the driver's message in its own (TypeORM's QueryFailedError, Drizzle's
 * DrizzleQueryError), so it is described without its message too. `{ code }` when it is.
 */
export function redactionOf(
  error: unknown,
  read: (f: () => unknown) => unknown,
): { code: string | undefined } | undefined {
  if (!isObject(error)) return undefined;

  if (redacted.has(error)) return { code: redacted.get(error) };

  const wrapper = error as { cause?: unknown; driverError?: unknown };

  for (const inner of [read(() => wrapper.cause), read(() => wrapper.driverError)])
    if (isObject(inner) && redacted.has(inner)) return { code: redacted.get(inner) };

  return undefined;
}

/**
 * A stack's frames, without its `Type: message` header: everything up to the end of the
 * message's first occurrence is cut (a message of several lines included), then only `at`
 * lines are kept, so no line of the message survives. Undefined without frames.
 */
export function framesOf(stack: string | undefined, message: string): string | undefined {
  if (!stack) return undefined;

  const at = message ? stack.indexOf(message) : -1;
  const rest = at === -1 ? stack : stack.slice(at + message.length);
  const frames = rest.split('\n').filter((line) => /^\s+at\s/.test(line));

  return frames.length ? frames.join('\n') : undefined;
}
