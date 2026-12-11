import type { SerializedError } from '../workflows.types';

/**
 * JSON text for a value the journal keeps; `undefined` is SQL NULL. Throws a TypeError naming
 * `what` for a value JSON can't carry (a BigInt, a cycle).
 */
export function toJson(value: unknown, what: string): string | null {
  if (value === undefined) return null;

  try {
    return JSON.stringify(value) ?? null;
  } catch (error) {
    throw new TypeError(`${what} must be JSON-serializable: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

export function fromJson(text: unknown): unknown {
  if (text === null || text === undefined) return undefined;

  if (typeof text !== 'string') return text;

  return JSON.parse(text);
}

/**
 * The value as it comes back from the journal: what a live run returns equals what a replay
 * returns (a Date becomes its ISO string, `undefined` fields vanish).
 */
export function roundTrip<T>(value: T, what: string): T {
  const text = toJson(value, what);

  return (text === null ? undefined : JSON.parse(text)) as T;
}

export function serializeError(error: unknown, depth = 0): SerializedError {
  if (error instanceof Error) {
    const out: SerializedError = { name: error.name, message: error.message };

    if (error.stack) out.stack = error.stack;

    if (error.cause !== undefined && depth < 3) out.cause = serializeError(error.cause, depth + 1);

    return out;
  }

  if (isSerializedError(error)) return error;

  return { name: 'Error', message: typeof error === 'string' ? error : safeString(error) };
}

export function isSerializedError(value: unknown): value is SerializedError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as SerializedError).name === 'string' &&
    typeof (value as SerializedError).message === 'string'
  );
}

function safeString(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** A short stable hash of JSON text (to tell a repeated start from a conflicting one). */
export function hashText(text: string | null): string {
  return Bun.hash(text ?? 'undefined').toString(16);
}
