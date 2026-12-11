import type { OutboxDeadLetter } from '../interfaces/dead-letter.interface';
import type { OutboxRow } from '../interfaces/outbox-dialect.interface';
import type { OutboxMessage } from '../interfaces/outbox-message.interface';
import type { DeadLetterReason, OutboxHeaders } from '../outbox.types';

/** A bigint column: Postgres returns strings, SQLite and MySQL numbers. */
export const num = (value: number | string | bigint | null | undefined): number =>
  value === null || value === undefined ? 0 : Number(value);

function parse(text: string | null, what: string, id: string): unknown {
  if (text === null) return undefined;

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`outbox message ${id}: its ${what} column is not valid JSON`, { cause: error });
  }
}

export function toMessage(row: OutboxRow): OutboxMessage {
  return Object.freeze({
    id: row.id,
    topic: row.topic,
    key: row.message_key ?? undefined,
    payload: parse(row.payload, 'payload', row.id),
    headers: (parse(row.headers, 'headers', row.id) as OutboxHeaders | undefined) ?? {},
    createdAt: new Date(num(row.created_at)),
    attempt: num(row.attempts),
  });
}

export function toDeadLetter(row: OutboxRow): OutboxDeadLetter {
  return Object.freeze({
    ...toMessage(row),
    attempts: num(row.attempts),
    lastError: row.last_error ?? undefined,
    reason: (row.dead_reason ?? 'exhausted') as DeadLetterReason,
    failedAt: new Date(num(row.failed_at)),
  });
}

/** An error as one line for `last_error` (bounded, so a huge message can't bloat the row). */
export function errorText(error: unknown): string {
  const text =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? 'unknown error');

  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
}
