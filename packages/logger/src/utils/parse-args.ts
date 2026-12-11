import type { LogParts } from '../logger-core';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;

  if (typeof value === 'object' && value !== null)
    return Bun.inspect(value, { depth: 3, colors: false, compact: true });

  return String(value);
}

/**
 * A log call's arguments, console or pino style:
 *
 *   log.info('created', { userId })      // message, then fields
 *   log.error('failed', error)           // an Error becomes `err`
 *   log.info({ userId }, 'created')      // fields first
 *   log.error(error)                     // the error's message
 *   log.info('took', 12, 'ms')           // other values are appended to the message
 */
export function parseArgs(args: ArrayLike<unknown>): LogParts {
  const first = args[0];
  let i = 1;
  let msg: string;
  let err: unknown;
  let fields: Record<string, unknown> | undefined;

  if (typeof first === 'string') msg = first;
  else if (first instanceof Error) {
    err = first;

    if (typeof args[1] === 'string') {
      msg = args[1];
      i = 2;
    } else msg = first.message;
  } else if (isPlainObject(first)) {
    fields = first;

    if (fields.err instanceof Error) {
      err = fields.err;
      const { err: _, ...rest } = fields;

      fields = rest;
    }

    if (typeof args[1] === 'string') {
      msg = args[1];
      i = 2;
    } else msg = '';
  } else msg = first === undefined ? '' : text(first);

  for (; i < args.length; i++) {
    const arg = args[i];

    if (arg instanceof Error && err === undefined) err = arg;
    else if (isPlainObject(arg)) fields = fields ? { ...fields, ...arg } : arg;
    else if (arg !== undefined) msg = msg ? `${msg} ${text(arg)}` : text(arg);
  }

  return { msg, err, fields };
}
