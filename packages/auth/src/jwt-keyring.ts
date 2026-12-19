import type { Jwks, JwtKey } from './interfaces/jwt-key.interface';
import type { AlgorithmSpec } from './jwt.constants';
import { importJwtKey, type ResolvedKey } from './utils/import-jwt-key.util';

/**
 * The service's own keys, imported once (WebCrypto's importKey is asynchronous, so the first
 * use, or ready(), waits for it). Finds the key to sign with and the keys a token may have been
 * signed with.
 * @internal
 */
export class JwtKeyring {
  private loaded: Promise<ResolvedKey[]> | undefined;

  constructor(
    private readonly inputs: readonly JwtKey[],
    private readonly signingKid: string | undefined,
  ) {
    if (!Array.isArray(inputs)) throw new TypeError('JWT: keys must be an array of { alg, key }');
  }

  get size(): number {
    return this.inputs.length;
  }

  /** Every key, imported; rejects (with what's wrong) when one can't be. */
  keys(): Promise<ResolvedKey[]> {
    this.loaded ??= this.load();

    return this.loaded;
  }

  /**
   * The key sign() uses: the one with `kid` (default: signingKey) that can sign, else the first
   * key that can. A public key sharing that kid (the same key pair published for verifying) is
   * passed over; two signing keys under one kid are refused rather than picked between.
   */
  async signer(kid: string | undefined): Promise<ResolvedKey & { signer: CryptoKey }> {
    const keys = await this.keys();
    const want = kid ?? this.signingKid;

    if (want === undefined) {
      const first = keys.find(canSign);

      if (!first) throw new Error('JWT: no key can sign: add a secret or a private key to keys');

      return first;
    }

    const named = keys.filter((k) => k.kid === want);
    const signers = named.filter(canSign);

    if (signers.length === 1) return signers[0]!;

    if (signers.length > 1)
      throw new Error(`JWT: several keys with kid ${JSON.stringify(want)} can sign`);

    throw new Error(
      named.length === 0
        ? `JWT: no key with kid ${JSON.stringify(want)}`
        : `JWT: the key ${JSON.stringify(want)} is a public key; it can only verify`,
    );
  }

  /**
   * The keys for a token's header, as RemoteJwks.lookup() does. A key without a kid matches
   * any kid: a single shared secret often has none while the issuer still writes one.
   */
  async lookup(
    kid: string | undefined,
    spec: AlgorithmSpec,
  ): Promise<{ keys: ResolvedKey[]; mismatched: boolean; exact: boolean }> {
    const all = await this.keys();
    const named = all.filter((k) => kid === undefined || k.kid === kid || k.kid === undefined);
    const keys = named.filter((k) => k.spec === spec);

    return {
      keys,
      mismatched: keys.length === 0 && named.length > 0,
      exact: kid !== undefined && keys.some((k) => k.kid === kid),
    };
  }

  /** The public keys to publish, as a JSON Web Key Set. */
  async jwks(): Promise<Jwks> {
    const keys = await this.keys();

    return {
      keys: keys.flatMap((k, i) =>
        k.jwk && this.inputs[i]!.publish !== false
          ? [{ ...k.jwk, kid: k.kid, alg: k.alg, use: 'sig' }]
          : [],
      ),
    };
  }

  private async load(): Promise<ResolvedKey[]> {
    const keys = await Promise.all(this.inputs.map((k, i) => importJwtKey(k, `keys[${i}]`)));
    const seen = new Set<string>();

    for (const k of keys) {
      const id = `${k.kid}\u0000${k.alg}`;

      if (k.kid !== undefined && seen.has(id))
        throw new TypeError(`JWT: two keys share kid ${JSON.stringify(k.kid)} and alg ${k.alg}`);

      seen.add(id);
    }

    if (this.signingKid !== undefined) {
      const signers = keys.filter((k) => k.kid === this.signingKid && canSign(k)).length;

      if (signers !== 1)
        throw new TypeError(
          signers === 0
            ? `JWT: signingKey ${JSON.stringify(this.signingKid)} is not the kid of a key that can sign`
            : `JWT: signingKey ${JSON.stringify(this.signingKid)} names ${signers} keys that can sign; give them distinct kids`,
        );
    }

    return keys;
  }
}

function canSign(key: ResolvedKey): key is ResolvedKey & { signer: CryptoKey } {
  return key.signer !== undefined;
}
