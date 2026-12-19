import { expect } from 'bun:test';
import type { Jwk, RemoteJwksOptions } from 'bunavel/auth';
import * as jose from 'jose';

export const JWKS_URL = 'https://id.example/.well-known/jwks.json';

/** A token issuer with one key pair: its public JWK and a signer. */
export async function issuer(alg: 'RS256' | 'ES256' | 'EdDSA', kid: string) {
  const pair = await jose.generateKeyPair(alg, { extractable: true });
  const jwk = { ...(await jose.exportJWK(pair.publicKey)), kid, alg, use: 'sig' };
  const sign = (claims: jose.JWTPayload = {}, header: Partial<jose.JWTHeaderParameters> = {}) =>
    new jose.SignJWT({ sub: 'u1', ...claims })
      .setProtectedHeader({ alg, kid, ...header })
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(pair.privateKey);

  return { jwk, sign, pair };
}

/**
 * A fake identity provider: serves `keys`, counts fetches. `hold` (when set) delays every
 * response until it resolves; `fail` makes the fetch itself reject.
 */
export function provider(initial: Jwk[]) {
  const state = {
    keys: initial,
    calls: 0,
    status: 200,
    body: undefined as string | Uint8Array<ArrayBuffer> | undefined,
    hold: undefined as Promise<void> | undefined,
    fail: false,
  };

  const fetch: RemoteJwksOptions['fetch'] = async (_input, init) => {
    state.calls++;
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    if (state.fail) throw new TypeError('connection refused');

    await state.hold;

    return new Response(state.body ?? JSON.stringify({ keys: state.keys }), {
      status: state.status,
    });
  };

  return { state, fetch };
}
