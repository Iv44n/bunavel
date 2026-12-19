import type { JwtOptions, JwtPayload, JwtSignOptions } from '../interfaces/jwt-options.interface';
import { toSeconds } from './to-seconds.util';

/**
 * The claims sign() writes: the payload's own, then the service's defaults where the payload
 * has none, then this call's options over both. `now` is seconds since the epoch.
 * @internal
 */
export function buildClaims(
  payload: object,
  options: JwtSignOptions,
  defaults: Pick<JwtOptions, 'issuer' | 'audience' | 'expiresIn'>,
  now: number,
): JwtPayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload))
    throw new TypeError('JWT: sign() takes a plain object payload');

  const claims: JwtPayload = { ...payload };

  const set = <K extends keyof JwtPayload>(
    name: K,
    own: JwtPayload[K],
    fallback: JwtPayload[K],
  ) => {
    if (own !== undefined) claims[name] = own;
    else if (claims[name] === undefined && fallback !== undefined) claims[name] = fallback;
  };

  if (options.issuedAt !== false) set('iat', undefined, now);

  const expiresIn = options.expiresIn;

  if (expiresIn === null) delete claims.exp;
  else {
    const fallback = defaults.expiresIn;

    set(
      'exp',
      expiresIn === undefined ? undefined : now + toSeconds(expiresIn, 'expiresIn'),
      fallback === null || fallback === undefined
        ? undefined
        : now + toSeconds(fallback, 'expiresIn'),
    );
  }

  if (options.notBefore !== undefined) claims.nbf = now + toSeconds(options.notBefore, 'notBefore');

  set('iss', options.issuer, defaults.issuer);
  set('aud', audienceOf(options.audience), audienceOf(defaults.audience));
  set('sub', options.subject, undefined);
  set('jti', options.jwtId === true ? crypto.randomUUID() : options.jwtId, undefined);

  return claims;
}

function audienceOf(
  audience: string | readonly string[] | undefined,
): string | string[] | undefined {
  if (audience === undefined || typeof audience === 'string') return audience;

  return audience.length === 1 ? audience[0] : [...audience];
}
