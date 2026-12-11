import type { NewRow } from '../dialects/outbox-store';
import type { OutboxMessageInput } from '../interfaces/outbox-message.interface';
import { MAX_ID_LENGTH, MAX_NAME_LENGTH } from '../outbox.constants';
import { toMs } from './to-ms';

function text(value: unknown, what: string, max: number): string {
  if (typeof value !== 'string' || value === '' || value.length > max)
    throw new TypeError(
      `Outbox.add: ${what} must be a non-empty string of at most ${max} characters, got ${typeof value === 'string' ? `${value.length} characters` : String(value)}`,
    );

  return value;
}

/** Validate one `add()` message and serialize it. Throws before anything is written. */
export function buildRow(input: OutboxMessageInput): NewRow {
  if (typeof input !== 'object' || input === null)
    throw new TypeError('Outbox.add: a message must be an object { topic, payload }');

  const topic = text(input.topic, 'topic', MAX_NAME_LENGTH);
  const key = input.key === undefined ? null : text(input.key, 'key', MAX_NAME_LENGTH);
  const id = input.id === undefined ? Bun.randomUUIDv7() : text(input.id, 'id', MAX_ID_LENGTH);
  const payload = JSON.stringify(input.payload);

  if (payload === undefined)
    throw new TypeError(
      `Outbox.add: the payload of "${topic}" can't be serialized to JSON (got ${typeof input.payload}); use null for none`,
    );

  let headers: string | null = null;

  if (input.headers !== undefined) {
    const h = input.headers;

    if (
      typeof h !== 'object' ||
      h === null ||
      Array.isArray(h) ||
      !Object.values(h).every((v) => typeof v === 'string')
    )
      throw new TypeError('Outbox.add: headers must be an object of string values');

    headers = JSON.stringify(h);
  }

  if (input.availableAt !== undefined && input.delay !== undefined)
    throw new TypeError('Outbox.add: pass availableAt or delay, not both');

  let availableAt: number | undefined;

  if (input.availableAt !== undefined) {
    const at = input.availableAt instanceof Date ? input.availableAt.getTime() : input.availableAt;

    if (typeof at !== 'number' || !Number.isFinite(at))
      throw new TypeError(
        `Outbox.add: availableAt must be a Date or epoch ms, got ${String(input.availableAt)}`,
      );

    availableAt = Math.trunc(at);
  }

  const delayMs =
    input.delay === undefined ? 0 : Math.trunc(toMs(input.delay, 'Outbox.add delay', true));

  return { id, topic, key, payload, headers, availableAt, delayMs };
}
