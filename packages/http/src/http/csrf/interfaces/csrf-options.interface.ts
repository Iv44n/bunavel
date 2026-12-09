import type { RequestContext } from '../../interfaces/ctx.interface';

/** The token half of CSRF protection: a signed token in a cookie, echoed by the page. */
export interface CsrfTokenOptions {
  /** Cookie holding the token (default `'__Host-csrf'` when `secure`, else `'csrf'`). */
  cookie?: string;
  /** Header an SPA sends the token in (default `'x-csrf-token'`). */
  header?: string;
  /** Form field a server-rendered form sends it in (default `'_csrf'`). */
  field?: string;
  /** Milliseconds a token stays valid (default 24 hours). */
  expiresIn?: number;
  /**
   * Binds tokens to the signed-in user or session, so one user's token is useless to another
   * (recommended). Return undefined for anonymous requests.
   */
  sessionId?: (ctx: RequestContext) => string | undefined;
  /** Secure cookie (default: when NODE_ENV is 'production'). */
  secure?: boolean;
  /**
   * Keep page scripts from reading the cookie (default false: an SPA reads it to send the
   * header). Server-rendered forms that embed the token can turn it on.
   */
  httpOnly?: boolean;
}

export interface CsrfOptions {
  /**
   * HMAC secret for tokens (Bun.CSRF), the same on every instance. Default: the
   * `CSRF_SECRET` environment variable; in development, Bun's random per-process secret.
   * Required in production when tokens are on.
   */
  secret?: string;
  /**
   * Origins besides the app's own that may send unsafe requests (`'https://admin.example.com'`):
   * a cross-site request from one of these passes the origin check.
   */
  trustedOrigins?: string[];
  /** Let requests from the same site but another origin (a sibling subdomain) through (default false). */
  allowSameSite?: boolean;
  /**
   * Also require a token (double-submit cookie: the cookie must match the header or form
   * field, and verify). Default false: the origin check alone stops CSRF in current browsers.
   */
  token?: boolean | CsrfTokenOptions;
  /** Paths to leave unchecked: exact paths, `'/webhooks/*'` prefixes, or RegExps. */
  exclude?: Array<string | RegExp>;
}
