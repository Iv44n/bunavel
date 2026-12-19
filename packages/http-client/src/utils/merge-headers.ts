import type { HeadersInput } from '../http-client.types';

/**
 * `input` written over `into` (a copy, or a new Headers): a record's `undefined` value
 * removes the header. Header names and values fetch would refuse throw a TypeError here.
 */
export function mergeHeaders(into: Headers | undefined, input: HeadersInput | undefined): Headers {
  const headers = new Headers(into);

  if (input === undefined) return headers;

  if (input instanceof Headers || Array.isArray(input)) {
    for (const [key, value] of new Headers(input)) headers.set(key, value);

    return headers;
  }

  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) headers.delete(key);
    else headers.set(key, value);
  }

  return headers;
}
