import { safeEqual } from 'bunavel/auth';
import type { TokenPayload } from './interfaces/token-payload.interface';

/** What `verify()` found: the payload, and whether it is past its expiry. */
export interface VerifiedToken {
  payload: TokenPayload;
  expired: boolean;
}

/**
 * Signed tokens: `<payload>.<signature>`, both base64url. The payload is JSON and the signature an
 * HMAC-SHA256 of it with APP_SECRET, so a client can read a token but can't change or forge one.
 */
export class Tokens {
  constructor(private readonly secret: string) {}

  sign(payload: TokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');

    return `${body}.${this.signature(body)}`;
  }

  /** The payload if the signature matches, else null. Callers check `expired`. */
  verify(token: string, now = Date.now()): VerifiedToken | null {
    const [body, signature, ...rest] = token.split('.');

    if (!body || !signature || rest.length > 0) return null;

    // Constant-time, so the response time doesn't reveal how much of a guess was right.
    if (!safeEqual(signature, this.signature(body))) return null;

    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as TokenPayload;

    return { payload, expired: payload.exp * 1000 <= now };
  }

  private signature(body: string): string {
    return new Bun.CryptoHasher('sha256', this.secret).update(body).digest('base64url');
  }
}
