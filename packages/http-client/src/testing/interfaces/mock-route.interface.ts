import type { BodyInit } from 'bun';
import type { Awaitable, HeadersInput } from '../../http-client.types';

/** A canned response: JSON (`json`) or a raw `body`, with a status and headers. */
export interface MockResponseInit {
  /** Default 200. */
  status?: number;
  statusText?: string;
  headers?: HeadersInput;
  /** Sent as JSON, with `content-type: application/json`. */
  json?: unknown;
  body?: BodyInit | null;
  /** Wait this many ms before answering; the request's abort ends the wait. */
  delay?: number;
}

/** A route's answer: a Response, a canned one, or a function of the request (it may throw). */
export type MockReply =
  Response | MockResponseInit | ((request: Request) => Awaitable<Response | MockResponseInit>);

/**
 * Which requests a route answers: a full path (`'/v1/users/1'`, any host, any query), a full URL
 * (`'https://api.x.com/users/1'`, any query), or a RegExp tested against the full URL.
 */
export type MockUrl = string | RegExp;

export interface MockRouteOptions {
  /** Answer this many requests, then stop matching. Default: every request. */
  times?: number;
}
