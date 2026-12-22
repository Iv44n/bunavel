import type { SseMessage } from './sse.interface';

const LINE_BREAK = /\r\n|\r|\n/;

/** Frames one message as `text/event-stream` text, ending with the blank line. */
export function formatSse(message: unknown): string {
  if (typeof message === 'string') return `${dataLines(message)}\n`;

  if (message === undefined) return '';

  if (!isMessage(message)) return `data: ${stringify(message)}\n\n`;

  const { data, event, type, id, retry, comment } = message as SseMessage;
  let out = '';

  if (comment !== undefined)
    for (const line of String(comment).split(LINE_BREAK)) out += `: ${line}\n`;

  const name = event ?? type;

  if (name !== undefined) out += `event: ${field(name, 'event')}\n`;

  if (id !== undefined) out += `id: ${field(String(id), 'id')}\n`;

  if (retry !== undefined) out += `retry: ${retryValue(retry)}\n`;

  if (data !== undefined)
    out += typeof data === 'string' ? dataLines(data) : `data: ${stringify(data)}\n`;
  // Browsers drop an event without a data line: a named event always gets one (empty data).
  else if (name !== undefined) out += 'data:\n';

  return `${out}\n`;
}

const MESSAGE_KEYS = new Set(['data', 'event', 'type', 'id', 'retry', 'comment']);

/**
 * A message is an object with a `data` key, or whose keys are all message fields
 * (`{ retry: 1000 }`, `{ comment: 'x' }`, `{ event: 'done' }`). Anything else is data.
 */
function isMessage(value: unknown): value is SseMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;

  if ('data' in value) return true;

  const keys = Object.keys(value);

  return keys.length > 0 && keys.every((k) => MESSAGE_KEYS.has(k));
}

function dataLines(text: string): string {
  if (!text.includes('\n') && !text.includes('\r')) return `data: ${text}\n`;

  let out = '';

  for (const line of text.split(LINE_BREAK)) out += `data: ${line}\n`;

  return out;
}

function stringify(value: unknown): string {
  const json = JSON.stringify(value);

  if (json === undefined) throw new TypeError(`SSE: ${typeof value} values can't be sent as data`);

  return json;
}

/** Event names and ids are single lines: a line break would let data forge other fields. */
function field(value: string, name: string): string {
  if (LINE_BREAK.test(value) || value.includes('\0'))
    throw new TypeError(`SSE: the ${name} must not contain line breaks or NUL`);

  return value;
}

export function retryValue(retry: number): number {
  if (!Number.isInteger(retry) || retry < 0)
    throw new TypeError('SSE: retry must be a non-negative integer (milliseconds)');

  return retry;
}
