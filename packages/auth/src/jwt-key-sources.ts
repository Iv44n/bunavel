import type { JwtOptions } from './interfaces/jwt-options.interface';
import type { RemoteJwksOptions } from './interfaces/jwt-key.interface';
import { MAX_SIGNATURE_ATTEMPTS, type AlgorithmSpec } from './jwt.constants';
import { JwtError } from './jwt.error';
import type { JwtKeyring } from './jwt-keyring';
import { RemoteJwks } from './remote-jwks';
import type { ResolvedKey } from './utils/import-jwt-key.util';

/**
 * What verify() made of one candidate key: it signed the token, it didn't, or it did but it is
 * bound to another issuer than the token names.
 * @internal
 */
export type KeyVerdict = 'accepted' | 'invalid_signature' | 'wrong_issuer';

/**
 * Where verify() finds the keys a token may have been signed with: the local keyring first,
 * then each remote key set in order.
 * @internal
 */
export class JwtKeySources {
  private readonly remotes: RemoteJwks[];

  constructor(
    private readonly keyring: JwtKeyring,
    jwks: JwtOptions['jwks'],
  ) {
    this.remotes = remoteSources(jwks).map((o) => new RemoteJwks(o));
  }

  get size(): number {
    return this.keyring.size + this.remotes.length;
  }

  /**
   * The first key that `accept` takes for a token's `kid` and algorithm. Keys are tried lazily:
   * the local keyring first, then each remote set in order, so a token one of the local keys
   * verifies never touches the network. Every set is searched (key ids are only unique within
   * one issuer's set, so two sets may both publish kid "1"), up to MAX_SIGNATURE_ATTEMPTS
   * signature checks per token on keys
   * that don't name the token's kid (keys that do are always tried). A set that can't be fetched is skipped; when no key accepted the
   * token, its JwksError is thrown ahead of any token error (the token may well be valid).
   */
  async find(
    kid: string | undefined,
    spec: AlgorithmSpec,
    accept: (key: ResolvedKey) => Promise<KeyVerdict>,
  ): Promise<ResolvedKey> {
    let tried = 0;
    let loose = 0;
    let capped = false;
    let named = false;
    let wrongIssuer = false;

    // Each attempt is a signature check: a token without a kid against many keys must not cost
    // unbounded work. Keys named by the token's kid aren't counted, so a token with a kid is
    // never turned away because of kid-less keys tried before its own.
    const pick = async (keys: readonly ResolvedKey[]) => {
      for (const key of keys) {
        if (kid === undefined || key.kid !== kid) {
          if (loose >= MAX_SIGNATURE_ATTEMPTS) {
            capped = true;
            continue;
          }

          loose++;
        } else named = true;

        tried++;

        const verdict = await accept(key);

        if (verdict === 'accepted') return key;

        wrongIssuer ||= verdict === 'wrong_issuer';
      }

      return undefined;
    };

    const local = await this.keyring.lookup(kid, spec);
    let mismatched = local.mismatched;
    let failure: unknown;
    let found = await pick(local.keys);

    if (found) return found;

    // A remote set never holds a shared secret (see importRemoteJwk), so HMAC stops here.
    if (spec.kty !== 'oct')
      for (const remote of this.remotes) {
        // Without a kid, every key left would be over the cap anyway.
        if (capped && kid === undefined) break;

        let result: Awaited<ReturnType<RemoteJwks['lookup']>>;

        try {
          result = await remote.lookup(kid, spec);
        } catch (error) {
          failure ??= error;
          continue;
        }

        mismatched ||= result.mismatched;
        found = await pick(result.keys);

        if (found) return found;
      }

    if (failure !== undefined) throw failure;

    // A key the token named was tried and refused: that's a bad signature, cap or not.
    if (capped && !named)
      throw new JwtError(
        'unknown_key',
        kid === undefined
          ? `The token has no kid and more than ${MAX_SIGNATURE_ATTEMPTS} keys match it; sign it with a kid`
          : `More than ${MAX_SIGNATURE_ATTEMPTS} keys without a kid match the token`,
      );

    if (tried > 0)
      throw wrongIssuer
        ? new JwtError('invalid_claim', 'The token issuer is not accepted')
        : new JwtError('invalid_signature', 'The token signature is invalid');

    throw mismatched
      ? new JwtError('algorithm_not_allowed', 'The token algorithm is not allowed for its key')
      : new JwtError('unknown_key', 'The token key is unknown');
  }
}

function remoteSources(jwks: JwtOptions['jwks']): RemoteJwksOptions[] {
  if (jwks === undefined) return [];

  const list = Array.isArray(jwks) ? jwks : [jwks];

  return list.map((s: string | URL | RemoteJwksOptions) =>
    typeof s === 'string' || s instanceof URL ? { url: s } : s,
  );
}
