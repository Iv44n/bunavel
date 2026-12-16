import type { Context } from '../../context';

/** One allowed origin: an exact origin (`'https://app.example.com'`) or a pattern. */
export type CorsOriginItem = string | RegExp;

/**
 * Which origins may read responses:
 * - `'*'` (the default): any origin, without credentials
 * - `true`: any origin, echoed back (so credentials can be allowed)
 * - a string, a RegExp, or a list of them: those origins only
 * - a function of the request's Origin: true to allow it, a string to send instead, false to
 *   refuse (it may return a promise). It runs where cors() is registered, so `ctx` has what
 *   earlier middleware set (a tenant, the user), and nothing set by later middleware or guards.
 *   On a response an earlier middleware answered or failed with, it runs after that one,
 *   without the state of any middleware that never ran (it may throw then: that response is
 *   sent without the CORS headers, and the error is logged once).
 * - `false`: CORS off (no headers)
 */
export type CorsOrigin =
  | boolean
  | CorsOriginItem
  | CorsOriginItem[]
  | ((origin: string, ctx: Context) => boolean | string | Promise<boolean | string>);

/**
 * Middleware registered before cors() also sees preflights: an auth check there answers them
 * 401, so every non-simple cross-origin request fails. Register cors() before auth, or let
 * `OPTIONS` requests with `Access-Control-Request-Method` through it.
 */
export interface CorsOptions {
  origin?: CorsOrigin;
  /**
   * Send `Access-Control-Allow-Credentials: true`, so browsers include cookies and read the
   * response (default false). Not allowed with `origin: '*'`.
   */
  credentials?: boolean;
  /** Methods a preflight allows (default GET, HEAD, PUT, PATCH, POST, DELETE). */
  methods?: string | string[];
  /** Request headers a preflight allows (default: whatever the preflight asks for). */
  allowedHeaders?: string | string[];
  /** Response headers the page may read beyond the safelisted ones (default none). */
  exposedHeaders?: string | string[];
  /** Seconds a browser may cache a preflight's answer (default: not sent, so the browser's own). */
  maxAge?: number;
  /** Pass preflights on to the route (or the 404) after adding the headers (default false). */
  preflightContinue?: boolean;
  /** The status of an answered preflight (default 204). */
  optionsSuccessStatus?: number;
  /**
   * Request headers to add to `Vary` on every response it handles, preflights and refused
   * origins included (default none). They join the fields cors() adds itself (`Origin`,
   * `Access-Control-Request-Headers`) and any `Vary` the response already has, each listed once.
   */
  vary?: string | string[];
}
