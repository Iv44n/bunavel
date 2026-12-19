import type { StandardSchemaV1 } from '@bunavel/core';

/** Milliseconds, or a string with a unit: `'200ms'`, `'1.5s'`, `'30s'`, `'5m'`, `'1h'`. */
export type { Duration } from '@bunavel/resilience';

export type Awaitable<T> = T | Promise<T>;

export type HttpMethod = 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'TRACE';

/** A query value: `undefined` and `null` remove the key (a default one too), an array repeats it. */
export type QueryValue = string | number | boolean | bigint | null | undefined;

export type QueryParams = Record<string, QueryValue | readonly QueryValue[]>;

/** Header values; `undefined` removes a header a client default set. */
export type HeadersRecord = Record<string, string | undefined>;

export type HeadersInput = HeadersRecord | Headers | [string, string][];

/**
 * How the body of a successful response is read into `data`:
 * - `'auto'` (default): JSON when the content type says so, nothing for 204/205/304 and HEAD,
 *   else text;
 * - `'json'`, `'text'`, `'bytes'` (a Uint8Array);
 * - `'stream'`: the body unread (`ReadableStream | null`), for downloads and server-sent events.
 *   The timeout still runs while it is read: set `timeout: false` for long ones.
 */
export type ResponseType = 'auto' | 'json' | 'text' | 'bytes' | 'stream';

/**
 * What sends one request: `fetch` by default. Swap it for a fake in tests
 * (`bunavel/http-client/testing`) or to route requests elsewhere.
 */
export type HttpTransport = (url: string, init: BunFetchRequestInit) => Promise<Response>;

/** Bun's fetch options the client passes through (TLS, proxy, Unix socket, redirect...). */
export type FetchOptions = Omit<BunFetchRequestInit, 'method' | 'headers' | 'body' | 'signal'>;

/** `data`'s type: the schema's output when one is given, else the type argument. */
export type DataOf<T, S> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : T;

/** Which statuses throw an HttpStatusError: `true` (any non-2xx), `false`, or a predicate. */
export type ThrowOnStatus = boolean | ((status: number) => boolean);
