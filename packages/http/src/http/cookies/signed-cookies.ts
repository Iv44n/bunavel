import { timingSafeEqual } from 'node:crypto';
import type { RequestContext } from '../interfaces/ctx.interface';
import type {
  SignedCookieInit,
  SignedCookiesOptions,
} from './interfaces/signed-cookies-options.interface';

/** A value read back with the key that signed it (0 is the current key). */
export interface VerifiedCookie {
  value: string;
  /** Signed with an older key: set it again to re-sign it with the current one. */
  stale: boolean;
}

/**
 * Tamper-proof cookies on Bun's CookieMap: set() appends an HMAC of the name and value
 * (`value.signature`, base64url), get() returns the value only when a key verifies it. The
 * name is part of what's signed, so a signed value can't be moved to another cookie.
 * Values are readable by the client: sign, don't encrypt, and keep secrets out of them.
 *
 *   const cookies = new SignedCookies({ keys: [config.get('COOKIE_KEY')] });
 *   cookies.set(ctx, 'sid', session.id, { maxAge: 3600 });
 *   const sid = cookies.get(ctx, 'sid'); // null when missing or tampered with
 *
 * `app.useSignedCookies(options)` makes one for the app, reached with `signedCookies(ctx)`.
 */
export class SignedCookies {
  private readonly hashers: Bun.CryptoHasher[];
  private readonly defaults: SignedCookieInit;

  constructor(options: SignedCookiesOptions) {
    const keys = typeof options.keys === 'string' ? [options.keys] : options.keys;

    if (!Array.isArray(keys) || keys.length === 0)
      throw new Error('SignedCookies: keys must name at least one key');

    for (const key of keys) {
      if (typeof key !== 'string' || key.length < 32)
        throw new Error('SignedCookies: each key must be a string of at least 32 characters');
    }

    const algorithm = options.algorithm ?? 'sha256';

    if (!['sha256', 'sha384', 'sha512'].includes(algorithm))
      throw new Error('SignedCookies: algorithm must be sha256, sha384 or sha512');

    // One keyed hasher per key, copied for each signature (HMAC hashers can't be reused).
    this.hashers = keys.map((key) => new Bun.CryptoHasher(algorithm, key));
    this.defaults = {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      ...options.defaults,
    };
  }

  /** The cookie's value if a key verifies it, else null (missing, unsigned or tampered with). */
  get(ctx: Pick<RequestContext, 'cookies'>, name: string): string | null {
    return this.verify(name, ctx.cookies.get(name))?.value ?? null;
  }

  /** Like get(), also saying whether an older key signed it (see VerifiedCookie.stale). */
  read(ctx: Pick<RequestContext, 'cookies'>, name: string): VerifiedCookie | null {
    return this.verify(name, ctx.cookies.get(name));
  }

  /** Whether the request carries a validly signed cookie named `name`. */
  has(ctx: Pick<RequestContext, 'cookies'>, name: string): boolean {
    return this.get(ctx, name) !== null;
  }

  /** Sets a signed cookie on the response, with the secure defaults under `options`. */
  set(
    ctx: Pick<RequestContext, 'cookies'>,
    name: string,
    value: string,
    options?: SignedCookieInit,
  ): void {
    ctx.cookies.set(name, this.sign(name, value), { ...this.defaults, ...options });
  }

  /** Deletes the cookie (with the defaults' path and domain, which a browser must match). */
  delete(ctx: Pick<RequestContext, 'cookies'>, name: string, options?: SignedCookieInit): void {
    const o = { ...this.defaults, ...options };

    ctx.cookies.delete({ name, path: o.path, domain: o.domain });
  }

  /** `value` with its signature, as set() stores it. */
  sign(name: string, value: string): string {
    return `${value}.${this.mac(0, name, value)}`;
  }

  /** The value inside a signed string, or null when no key verifies it. */
  unsign(name: string, signed: string): string | null {
    return this.verify(name, signed)?.value ?? null;
  }

  private verify(name: string, signed: string | null): VerifiedCookie | null {
    if (signed === null) return null;

    const dot = signed.lastIndexOf('.');

    if (dot === -1) return null;

    const value = signed.slice(0, dot);
    const given = Buffer.from(signed.slice(dot + 1));

    for (let i = 0; i < this.hashers.length; i++) {
      const expected = Buffer.from(this.mac(i, name, value));

      if (given.length === expected.length && timingSafeEqual(given, expected))
        return { value, stale: i > 0 };
    }

    return null;
  }

  private mac(key: number, name: string, value: string): string {
    // The name and value, separated by a byte neither can contain.
    return this.hashers[key]!.copy().update(`${name}\u0000${value}`).digest('base64url');
  }
}
