import type { BodyInit } from 'bun';
import type { HttpMethod } from '../http-client.types';

/**
 * One attempt as it is about to be sent. Interceptors' `onRequest` may change its URL,
 * headers and body (an auth header, a signature); every attempt gets a fresh copy.
 */
export interface OutgoingRequest {
  /** The client's name (`'default'` for the default client). */
  readonly client: string;
  readonly method: HttpMethod;
  url: URL;
  headers: Headers;
  body: BodyInit | null;
  /** 1 for the first attempt, 2 for the first retry, and so on. */
  readonly attempt: number;
  /** Aborts when the attempt times out or the caller (or the call it runs in) aborts. */
  readonly signal: AbortSignal;
}
