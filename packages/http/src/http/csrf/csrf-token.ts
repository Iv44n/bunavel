import { timingSafeEqual } from 'node:crypto';
import { skipCompression } from '../compression/skip-compression';
import type { RequestContext } from '../interfaces/ctx.interface';
import { CsrfException } from './csrf.exception';
import type { CsrfTokenOptions } from './interfaces/csrf-options.interface';

/** Token settings, resolved once. @internal */
export interface TokenConfig {
  secret: string | undefined;
  cookie: string;
  header: string;
  field: string;
  expiresIn: number;
  secure: boolean;
  httpOnly: boolean;
  sessionId: ((ctx: RequestContext) => string | undefined) | undefined;
}

/** The token settings each request was checked with, for csrfToken(). */
const configs = new WeakMap<object, TokenConfig>();
/** A token made for this request (its cookie is set on the response). */
const issued = new WeakMap<object, string>();

const DAY = 24 * 60 * 60 * 1000;

/** @internal */
export function tokenConfig(o: CsrfTokenOptions, secret: string | undefined): TokenConfig {
  const secure = o.secure ?? process.env.NODE_ENV === 'production';
  const expiresIn = o.expiresIn ?? DAY;

  if (!Number.isInteger(expiresIn) || expiresIn <= 0)
    throw new Error('csrf(): token.expiresIn must be a positive number of milliseconds');

  const cookie = o.cookie ?? (secure ? '__Host-csrf' : 'csrf');

  if (cookie.startsWith('__Host-') && !secure)
    throw new Error(`csrf(): a '__Host-' cookie (${cookie}) needs secure: true`);

  return {
    secret,
    cookie,
    header: (o.header ?? 'x-csrf-token').toLowerCase(),
    field: o.field ?? '_csrf',
    expiresIn,
    secure,
    httpOnly: o.httpOnly === true,
    sessionId: o.sessionId,
  };
}

/** Remembers the request's settings, for csrfToken(). @internal */
export const attachToken = (ctx: object, config: TokenConfig): void => {
  configs.set(ctx, config);
};

const verify = (c: TokenConfig, token: string, ctx: RequestContext): boolean => {
  try {
    return Bun.CSRF.verify(token, {
      secret: c.secret,
      maxAge: c.expiresIn,
      sessionId: c.sessionId?.(ctx),
    });
  } catch {
    return false; // malformed
  }
};

/**
 * The request's CSRF token: the one in its cookie while that is still valid, else a new one,
 * whose cookie is set on the response. Send it back in the `x-csrf-token` header (an SPA reads
 * it from the cookie or from an endpoint that returns this) or as the `_csrf` form field:
 *
 *   `<input type="hidden" name="_csrf" value="${csrfToken(ctx)}">`
 *
 * Needs `app.useCsrf({ token: true })` (or the csrf() middleware with tokens) on the route.
 * The response is then sent uncompressed (see skipCompression()).
 */
export function csrfToken(ctx: RequestContext): string {
  const c = configs.get(ctx);

  if (c === undefined)
    throw new Error(
      'csrfToken(): CSRF tokens are not on for this route (app.useCsrf({ token: true }))',
    );

  // The token is a secret in a response that may echo attacker input: compressing them together
  // would leak it through the size (BREACH), so this response goes out uncompressed.
  skipCompression(ctx);
  const made = issued.get(ctx);

  if (made !== undefined) return made;

  const current = ctx.cookies.get(c.cookie);

  if (current !== null && verify(c, current, ctx)) return current;

  const token = Bun.CSRF.generate(c.secret, {
    expiresIn: c.expiresIn,
    sessionId: c.sessionId?.(ctx),
  });

  issued.set(ctx, token);
  ctx.cookies.set(c.cookie, token, {
    path: '/',
    sameSite: 'lax',
    secure: c.secure,
    httpOnly: c.httpOnly,
    maxAge: Math.floor(c.expiresIn / 1000),
  });

  return token;
}

/** An `<input type="hidden">` carrying the token, for server-rendered forms. */
export function csrfField(ctx: RequestContext): string {
  const c = configs.get(ctx);
  const token = csrfToken(ctx);

  return `<input type="hidden" name="${c!.field}" value="${token}">`;
}

/**
 * Throws a CsrfException unless the request carries a token (header, else form field) that
 * equals its cookie and verifies (signature, age, session). @internal
 */
export async function checkToken(c: TokenConfig, ctx: RequestContext): Promise<void> {
  const cookie = ctx.cookies.get(c.cookie);
  let sent = ctx.req.headers.get(c.header);

  if (sent === null) {
    const type = ctx.req.headers.get('content-type') ?? '';

    if (type.includes('form')) {
      const value = (await ctx.formData()).get(c.field);

      sent = typeof value === 'string' ? value : null;
    }
  }

  if (sent === null || sent === '' || cookie === null) throw new CsrfException('token-missing');

  const a = Buffer.from(sent);
  const b = Buffer.from(cookie);

  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new CsrfException('token-mismatch');

  if (!verify(c, sent, ctx)) throw new CsrfException('token-invalid');
}
