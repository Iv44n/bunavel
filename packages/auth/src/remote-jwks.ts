import type { JwtAlgorithm, RemoteJwksOptions } from './interfaces/jwt-key.interface';
import {
  DEFAULT_JWKS_CACHE_MAX_AGE,
  DEFAULT_JWKS_COOLDOWN,
  DEFAULT_JWKS_MAX_BYTES,
  DEFAULT_JWKS_MAX_STALE_ON_ERROR,
  DEFAULT_JWKS_TIMEOUT,
  MAX_JWKS_KEYS,
  type AlgorithmSpec,
} from './jwt.constants';
import { JwksError } from './jwt.error';
import type { ResolvedKey } from './utils/import-jwt-key.util';
import { importRemoteJwk } from './utils/import-remote-jwk.util';
import { parseJsonObject } from './utils/parse-json-object.util';
import { readLimitedBody } from './utils/read-limited-body.util';
import { specOf } from './utils/spec-of.util';
import { toSeconds } from './utils/to-seconds.util';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A remote JSON Web Key Set, fetched on first use and cached:
 * - younger than `cacheMaxAge`: used as is;
 * - between `cacheMaxAge` and `staleMaxAge`: still used, while one refetch runs in the
 *   background (stale-while-revalidate);
 * - older than `staleMaxAge`: the lookup waits for a refetch, so a key the provider revoked
 *   stops verifying however long the app sat idle.
 * A token naming a `kid` the cached set lacks also waits for a refetch (the issuer rotated
 * keys). Fetches happen at most once per `cooldown`, concurrent lookups sharing one. A fetch
 * that fails (no connection, a timeout, a 5xx or 429, a body that isn't a key set) keeps the
 * cached keys, until the set has gone unrefreshed for `maxStaleOnError`: then lookups throw
 * (fail closed) until a fetch succeeds. A 404 or 410 is the provider saying the set is gone: the
 * cached keys are dropped at once, and the first refetch after that skips the cooldown. A successful fetch replaces the set entirely, so a key the
 * provider stopped publishing is gone from then on.
 * @internal
 */
export class RemoteJwks {
  readonly url: URL;
  private readonly cacheMaxAge: number;
  private readonly staleMaxAge: number;
  private readonly maxStaleOnError: number;
  private readonly cooldown: number;
  private readonly timeout: number;
  private readonly maxBytes: number;
  private readonly rsaAlgorithms: readonly JwtAlgorithm[];
  private readonly fetch: NonNullable<RemoteJwksOptions['fetch']>;
  private readonly headers: Record<string, string>;
  private readonly issuer: string | undefined;
  private keys: ResolvedKey[] | undefined;
  /** When the set was last fetched successfully, and when a fetch was last tried (ms). */
  private fetchedAt = Number.NEGATIVE_INFINITY;
  private triedAt = Number.NEGATIVE_INFINITY;
  private inflight: Promise<void> | undefined;
  /** Set when a 404 or 410 dropped the keys: the next fetch may skip the cooldown, once. */
  private retryNow = false;

  constructor(options: RemoteJwksOptions) {
    this.url = new URL(options.url);

    const local = this.url.protocol === 'http:' && LOCAL_HOSTS.has(this.url.hostname);

    if (this.url.protocol !== 'https:' && !local)
      throw new TypeError(`JWT: the key set URL must be https: (got ${this.url.href})`);

    this.cacheMaxAge =
      toSeconds(options.cacheMaxAge ?? DEFAULT_JWKS_CACHE_MAX_AGE, 'cacheMaxAge') * 1000;
    this.staleMaxAge =
      options.staleMaxAge === undefined
        ? this.cacheMaxAge * 2
        : toSeconds(options.staleMaxAge, 'staleMaxAge') * 1000;

    if (this.staleMaxAge < this.cacheMaxAge)
      throw new RangeError('JWT: the key set staleMaxAge must be at least its cacheMaxAge');

    const onError = options.maxStaleOnError;

    // Unset, it stretches to cover staleMaxAge (a cacheMaxAge of '1d' makes that 2d); only an
    // explicit value below staleMaxAge is a mistake.
    if (onError === undefined)
      this.maxStaleOnError = Math.max(
        toSeconds(DEFAULT_JWKS_MAX_STALE_ON_ERROR, 'maxStaleOnError') * 1000,
        this.staleMaxAge,
      );
    else {
      this.maxStaleOnError =
        onError === Number.POSITIVE_INFINITY
          ? onError
          : toSeconds(onError, 'maxStaleOnError') * 1000;

      if (this.maxStaleOnError < this.staleMaxAge)
        throw new RangeError('JWT: the key set maxStaleOnError must be at least its staleMaxAge');
    }

    this.cooldown = toSeconds(options.cooldown ?? DEFAULT_JWKS_COOLDOWN, 'cooldown') * 1000;
    this.timeout = toSeconds(options.timeout ?? DEFAULT_JWKS_TIMEOUT, 'timeout') * 1000;
    this.maxBytes = options.maxBytes ?? DEFAULT_JWKS_MAX_BYTES;

    // NaN or Infinity would make every size comparison false: no limit at all.
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes < 1)
      throw new RangeError('JWT: the key set maxBytes must be a positive integer');

    if (
      options.issuer !== undefined &&
      (typeof options.issuer !== 'string' || options.issuer === '')
    )
      throw new TypeError('JWT: the key set issuer must be a non-empty string');

    this.issuer = options.issuer;
    this.rsaAlgorithms = options.rsaAlgorithms ?? ['RS256'];

    for (const alg of this.rsaAlgorithms)
      if (specOf(alg)?.kty !== 'RSA')
        throw new TypeError(`JWT: rsaAlgorithms has a non-RSA alg ${alg}`);

    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.headers = { accept: 'application/json, application/jwk-set+json', ...options.headers };
  }

  /**
   * The keys for a token's header: those with its `kid` (or every key when it names none)
   * made for its algorithm, plus those with its `kid` for other algorithms (`mismatched`), so
   * the caller can tell an unknown key from a disallowed algorithm.
   */
  async lookup(
    kid: string | undefined,
    spec: AlgorithmSpec,
  ): Promise<{ keys: ResolvedKey[]; mismatched: boolean }> {
    const age = Date.now() - this.fetchedAt;

    if (this.keys === undefined || age >= this.staleMaxAge) await this.refetch();
    else if (age >= this.cacheMaxAge) this.revalidate();

    if (this.keys === undefined)
      throw new JwksError(`the key set at ${this.url.href} is unavailable (the last fetch failed)`);

    // Fail closed once the set has gone unrefreshed for too long: an outage that never ends
    // (or egress that's blocked) must not keep a revoked key valid forever.
    if (Date.now() - this.fetchedAt >= this.maxStaleOnError)
      throw new JwksError(
        `the key set at ${this.url.href} could not be refreshed for longer than maxStaleOnError`,
      );

    let found = this.match(kid, spec);

    if (found.keys.length === 0 && !found.mismatched && kid !== undefined) {
      await this.refetch();
      found = this.match(kid, spec);
    }

    return found;
  }

  /** Refetch in the background (failures are swallowed: the cached keys stay). */
  private revalidate(): void {
    if (!this.inflight && this.due()) void this.refresh(false);
  }

  /** Join a fetch in flight, or start one unless the last was tried within the cooldown. */
  private async refetch(): Promise<void> {
    if (this.inflight || this.due()) await this.refresh(false);
  }

  private due(): boolean {
    return this.retryNow || Date.now() - this.triedAt >= this.cooldown;
  }

  /**
   * Fetch the set now; concurrent callers share the fetch. With `mustSucceed` false, a failure
   * is swallowed while keys from an earlier fetch remain.
   */
  refresh(mustSucceed = true): Promise<void> {
    this.inflight ??= this.load().finally(() => (this.inflight = undefined));

    return mustSucceed || this.keys === undefined ? this.inflight : this.inflight.catch(() => {});
  }

  private match(kid: string | undefined, spec: AlgorithmSpec) {
    const named = (this.keys ?? []).filter((k) => kid === undefined || k.kid === kid);
    const keys = named.filter((k) => k.spec === spec);

    return { keys, mismatched: keys.length === 0 && named.length > 0 };
  }

  private async load(): Promise<void> {
    this.triedAt = Date.now();
    this.retryNow = false;
    let response: Response;

    try {
      response = await this.fetch(this.url, {
        headers: this.headers,
        // Bun documents AbortSignal.timeout() as the way to bound a fetch; a redirect is
        // refused so the set only ever comes from the configured origin.
        signal: AbortSignal.timeout(this.timeout),
        redirect: 'error',
      });
    } catch (error) {
      throw new JwksError(`fetching ${this.url.href} failed`, { cause: error });
    }

    if (!response.ok) {
      await response.body?.cancel();

      // The provider says the set is gone: keys it no longer serves must stop verifying now.
      if (response.status === 404 || response.status === 410) {
        // A one-off blip (a CDN purge, a deploy) shouldn't lock the set out for a whole
        // cooldown: the next lookup retries at once. Only a drop re-arms it, so a set that
        // stays gone is fetched at most once per cooldown.
        this.retryNow = this.keys !== undefined;
        this.keys = undefined;
        this.fetchedAt = Number.NEGATIVE_INFINITY;
      }

      throw new JwksError(`${this.url.href} answered ${response.status}`);
    }

    const body = await readLimitedBody(response, this.maxBytes);
    // A UTF-8 byte order mark isn't JSON; some servers send one anyway.
    const bom = body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf;
    const set = parseJsonObject(bom ? body.subarray(3) : body);

    if (!set || !Array.isArray(set.keys))
      throw new JwksError(`${this.url.href} did not return a key set ({ "keys": [...] })`);

    // Refused whole rather than cut: keeping the first entries could silently drop the key a
    // token needs. Counts as a failed fetch (the cached keys stay, up to maxStaleOnError).
    if (set.keys.length > MAX_JWKS_KEYS)
      throw new JwksError(
        `${this.url.href} returned ${set.keys.length} keys; at most ${MAX_JWKS_KEYS} are accepted`,
      );

    const imported = await Promise.all(
      set.keys.map((entry) => importRemoteJwk(entry, this.rsaAlgorithms, this.issuer)),
    );

    this.keys = imported.flat();
    this.fetchedAt = Date.now();
  }
}
