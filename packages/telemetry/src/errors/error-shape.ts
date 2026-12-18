import { redactText } from '@bunavel/core/internal';
import { framesOf, redactionOf } from './redacted-errors';

/*
 * How a thrown value is read: never throwing (getters may throw, a Proxy may trap or be
 * revoked), and with credentials stripped from its texts.
 */

/** Characters past a cut scanned with it, so a credential the cut would split goes whole. */
const CUT_MARGIN = 256;

/** A value read from a thrown object: getters may throw, a Proxy may trap or be revoked. */
function read(f: () => unknown): unknown {
  try {
    return f();
  } catch {
    return undefined;
  }
}

/** `String(value)` that never throws (a null-prototype object has no toString). */
export function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    try {
      return Object.prototype.toString.call(value);
    } catch {
      return typeof value;
    }
  }
}

/**
 * An error's `error.type` and status message, never throwing (a getter that throws, a
 * revoked Proxy): its name and message, or `typeof` and its text for anything else.
 */
export function errorSummary(error: unknown): { type: string; message: string } {
  const e = errorLike(error);
  const type = errorType(error);

  // A driver's message (see redacted-errors.ts): the database's code, else the type.
  if (e?.redacted) return { type, message: e.redacted.code ?? type };

  return { type, message: e ? e.message : safeString(error) };
}

/**
 * The `error.type` of spans and metrics, and `exception.type`: an Error's name; for another
 * object, its name only if it carries a string `stack` (an error from another realm), else
 * `Object` (a plain object's `name` is data, and the label's cardinality must stay bounded);
 * `typeof` for anything else. An Error's stack isn't read.
 */
export function errorType(error: unknown): string {
  if (error === null) return 'null';

  if (typeof error !== 'object') return typeof error;

  const e = error as Partial<Error>;
  const trusted =
    read(() => error instanceof Error) === true || typeof read(() => e.stack) === 'string';

  if (!trusted) return 'Object';

  const name = read(() => e.name || e.constructor?.name);

  return (typeof name === 'string' && name) || 'Error';
}

/** A text with credentials stripped (URL userinfo, tokens, secret pairs), then cut to `max`. */
export function cleanText(text: string, max: number): string {
  const redacted = redactText(text, max + CUT_MARGIN, Infinity, 'credentials');

  return redacted.length > max ? redacted.slice(0, max) : redacted;
}

/** What an error is described by: an Error, or an object shaped like one (another realm's). */
export interface ErrorLike {
  type: string;
  message: string;
  stack: string | undefined;
  cause: unknown;
  hasCause: boolean;
  /** AggregateError's errors (or any `errors` array on an error). */
  errors: unknown[] | undefined;
  /**
   * Set for a database driver's or Redis's error (or one wrapping it) whose message is never
   * recorded: `message` is empty, `stack` holds its frames only, and its causes aren't read.
   */
  redacted?: { code: string | undefined };
}

export function errorLike(value: unknown): ErrorLike | undefined {
  if (typeof value !== 'object' || value === null) return undefined;

  const e = value as Partial<Error> & { errors?: unknown };
  const isError = read(() => value instanceof Error) === true;
  const message = read(() => e.message);
  const stack = read(() => e.stack);

  if (!isError && typeof message !== 'string' && typeof stack !== 'string') return undefined;

  const redacted = redactionOf(value, read);

  if (redacted) {
    const type = errorType(value);
    const frames = framesOf(
      typeof stack === 'string' ? stack : undefined,
      safeString(message ?? ''),
    );

    return {
      type,
      message: '',
      stack: frames && `${type}\n${frames}`,
      cause: undefined,
      hasCause: false,
      errors: undefined,
      redacted,
    };
  }

  const errors = read(() => (Array.isArray(e.errors) ? [...e.errors] : undefined));

  return {
    type: errorType(value),
    message: safeString(message ?? ''),
    stack: typeof stack === 'string' && stack ? stack : undefined,
    cause: read(() => e.cause),
    hasCause: read(() => 'cause' in e) === true,
    errors: errors as unknown[] | undefined,
  };
}
