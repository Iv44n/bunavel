import type { HeadersInput, HeadersRecord } from '../client.types';

const isPlainObject = (value: object) => {
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

/**
 * Headers from what a call or the client was given. A plain object is a record: undefined
 * values are left out and others turned into strings. Anything else (Headers, pairs, a Map) is
 * what `new Headers()` takes.
 */
export function toHeaders(input: HeadersInput | HeadersRecord | undefined): Headers {
  if (!input || !isPlainObject(input)) return new Headers(input as HeadersInput);

  const headers = new Headers();

  for (const [name, value] of Object.entries(input as HeadersRecord))
    if (value !== undefined) headers.set(name, String(value));

  return headers;
}
