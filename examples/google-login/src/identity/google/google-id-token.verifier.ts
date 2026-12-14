import { Injectable, inject } from 'bunavel';
import { z } from 'zod';
import { AppConfig } from '../../config/app.config';

const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const CLOCK_SKEW_SECONDS = 30;
/** However keys are missing or stale, Google is asked at most this often. */
const MIN_REFETCH_MS = 30_000;
const FETCH_TIMEOUT_MS = 5_000;

const Header = z.object({ alg: z.literal('RS256'), kid: z.string() });

/** The claims of a Google ID token that the API relies on. */
export const GoogleClaims = z.object({
  iss: z.string(),
  aud: z.string(),
  sub: z.string(),
  iat: z.number(),
  exp: z.number(),
  nbf: z.number().optional(),
  email: z.email(),
  email_verified: z.boolean(),
  name: z.string().optional(),
  picture: z.string().optional(),
  nonce: z.string().optional(),
});

export type GoogleClaims = z.output<typeof GoogleClaims>;

const Jwks = z.object({
  keys: z.array(z.object({ kid: z.string(), kty: z.literal('RSA'), n: z.string(), e: z.string() })),
});

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/**
 * Verifies Google ID tokens with Web Crypto: an RS256 signature by one of Google's keys (from
 * GOOGLE_JWKS_URL), then issuer, audience (your client id), times, nonce and a verified email.
 * Returns the claims, or null for any token that fails a check.
 */
@Injectable()
export class GoogleIdTokenVerifier {
  private readonly config = inject(AppConfig);
  private keys = new Map<string, CryptoKey>();
  private keysExpireAt = 0;
  private lastFetchAt = Number.NEGATIVE_INFINITY;
  private inFlight: Promise<void> | undefined;

  async verify(token: string, nonce?: string): Promise<GoogleClaims | null> {
    const [header, payload, signature, extra] = token.split('.');

    if (!header || !payload || !signature || extra !== undefined) return null;

    try {
      const { kid } = Header.parse(decode(header));
      const key = await this.key(kid);
      const signed =
        key !== undefined &&
        (await crypto.subtle.verify(
          'RSASSA-PKCS1-v1_5',
          key,
          Buffer.from(signature, 'base64url'),
          new TextEncoder().encode(`${header}.${payload}`),
        ));

      if (!signed) return null;

      const claims = GoogleClaims.parse(decode(payload));
      const now = Date.now() / 1000;
      const valid =
        ISSUERS.includes(claims.iss) &&
        claims.aud === this.config.GOOGLE_CLIENT_ID &&
        claims.exp + CLOCK_SKEW_SECONDS >= now &&
        claims.iat - CLOCK_SKEW_SECONDS <= now &&
        (claims.nbf === undefined || claims.nbf - CLOCK_SKEW_SECONDS <= now) &&
        (nonce === undefined || claims.nonce === nonce) &&
        // An unverified address could belong to someone else.
        claims.email_verified === true;

      return valid ? claims : null;
    } catch {
      return null;
    }
  }

  /**
   * The public key for `kid`. The key set is refetched when it is stale or lacks `kid` (Google
   * rotated), at most once per MIN_REFETCH_MS, with one request shared by concurrent callers.
   * A failed fetch keeps the keys we have until they expire.
   */
  private async key(kid: string): Promise<CryptoKey | undefined> {
    const stale = Date.now() >= this.keysExpireAt;

    if ((stale || !this.keys.has(kid)) && Date.now() - this.lastFetchAt >= MIN_REFETCH_MS) {
      this.lastFetchAt = Date.now();
      this.inFlight ??= this.fetchKeys().finally(() => (this.inFlight = undefined));
    }

    await this.inFlight?.catch(() => undefined);

    return Date.now() < this.keysExpireAt ? this.keys.get(kid) : undefined;
  }

  private async fetchKeys(): Promise<void> {
    const res = await fetch(this.config.GOOGLE_JWKS_URL, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) throw new Error(`Google JWKS answered ${res.status}`);

    const { keys } = Jwks.parse(await res.json());
    const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1];
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const imported = await Promise.all(
      keys.map(async (jwk) => {
        const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);

        return [jwk.kid, key] as const;
      }),
    );

    this.keys = new Map(imported);
    this.keysExpireAt = Date.now() + Number(maxAge ?? 300) * 1000;
  }
}
