import { Injectable } from '@bunavel/core';
import {
  ARGON2,
  ARGON2_ALGORITHMS,
  ARGON2_MEMORY_COST,
  ARGON2_TIME_COST,
  BCRYPT,
  BCRYPT_COST,
  UINT32_MAX,
} from './auth.constants';
import type {
  LegacyPasswordVerifier,
  PasswordHashOptions,
  PasswordsOptions,
} from './interfaces/passwords-options.interface';
import { passwordHashAlgorithm } from './utils/password-hash-algorithm.util';
import { verifyBcrypt } from './utils/verify-bcrypt.util';

type Resolved =
  | { algorithm: 'argon2id' | 'argon2i' | 'argon2d'; memoryCost: number; timeCost: number }
  | { algorithm: 'bcrypt'; cost: number };

function resolve(options: PasswordHashOptions): Resolved {
  if (options.algorithm === 'bcrypt') {
    const cost = options.cost ?? BCRYPT_COST;

    if (!Number.isInteger(cost) || cost < 4 || cost > 31)
      throw new RangeError(`Passwords: bcrypt cost must be an integer from 4 to 31 (got ${cost})`);

    return { algorithm: 'bcrypt', cost };
  }

  const algorithm = options.algorithm === undefined ? 'argon2id' : options.algorithm;

  if (!ARGON2_ALGORITHMS.includes(algorithm))
    throw new RangeError(
      `Passwords: unknown algorithm '${String(algorithm)}' (use argon2id, argon2i, argon2d or bcrypt)`,
    );

  const memoryCost = options.memoryCost ?? ARGON2_MEMORY_COST;
  const timeCost = options.timeCost ?? ARGON2_TIME_COST;

  if (!Number.isInteger(memoryCost) || memoryCost < 8 || memoryCost > UINT32_MAX)
    throw new RangeError(
      `Passwords: argon2 memoryCost must be an integer from 8 to ${UINT32_MAX} (got ${memoryCost})`,
    );

  if (!Number.isInteger(timeCost) || timeCost < 1 || timeCost > UINT32_MAX)
    throw new RangeError(
      `Passwords: argon2 timeCost must be an integer from 1 to ${UINT32_MAX} (got ${timeCost})`,
    );

  return { algorithm, memoryCost, timeCost };
}

/**
 * Password hashing on Bun.password: argon2id by default, bcrypt on request.
 * Hashing and verifying run on Bun's worker threads, off the event loop.
 * Inject it (see PasswordsModule) or construct one: `new Passwords({ algorithm: 'bcrypt' })`.
 *
 *   const ok = await passwords.verify(input, user.passwordHash);
 *   if (ok && passwords.needsRehash(user.passwordHash)) await save(await passwords.hash(input));
 *
 * Passwords are hashed exactly as given (no Unicode normalization).
 */
@Injectable()
export class Passwords {
  private readonly params: Resolved;
  private readonly fallback: LegacyPasswordVerifier | undefined;

  constructor(options: PasswordsOptions = {}) {
    const { fallback, ...hashOptions } = options;

    this.params = resolve(hashOptions);
    this.fallback = fallback;
  }

  /** Hash with the configured algorithm. Rejects an empty password (almost always a bug). */
  async hash(password: string): Promise<string> {
    return Bun.password.hash(password, this.params);
  }

  /**
   * Does the password match the stored hash? Accepts any argon2 or bcrypt hash
   * (whatever its cost), and others through `fallback`. False for an empty
   * password, and for an empty or missing hash (e.g. a user who only signs in
   * with OAuth). Throws on a malformed argon2/bcrypt hash, and on any other
   * format when there is no `fallback`: a corrupt row should surface, not read as a wrong password.
   *
   * bcrypt hashes from other libraries only read a password's first 72 bytes,
   * while Bun pre-hashes longer input; for a longer password that fails the full
   * check, the first 72 bytes are tried too, so imported hashes keep working.
   */
  async verify(password: string, hash: string | null | undefined): Promise<boolean> {
    if (typeof password !== 'string' || password === '') return false;

    if (typeof hash !== 'string' || hash === '') return false;

    const algorithm = passwordHashAlgorithm(hash);

    if (algorithm === 'bcrypt') return verifyBcrypt(password, hash);

    if (algorithm !== null) return Bun.password.verify(password, hash);

    if (this.fallback) return (await this.fallback(password, hash)) === true;

    throw new Error(
      'Passwords: the stored hash is not argon2 or bcrypt. Pass a `fallback` verifier for legacy hashes.',
    );
  }

  /**
   * Was this hash made with other settings than the configured ones (another
   * algorithm, cost, or a non-Bun scheme)? Check after a successful verify, and
   * store a fresh hash if so. Synchronous: it only parses the hash.
   */
  needsRehash(hash: string): boolean {
    const p = this.params;

    if (p.algorithm === 'bcrypt') {
      const match = BCRYPT.exec(hash);

      return !match || Number(match[1]) !== p.cost;
    }

    const match = ARGON2.exec(hash);

    if (!match) return true;

    const [, algorithm, version, m, t, parallelism] = match;

    return (
      algorithm !== p.algorithm ||
      version !== '19' ||
      Number(m) !== p.memoryCost ||
      Number(t) !== p.timeCost ||
      parallelism !== '1'
    );
  }

  /**
   * verify() and needsRehash() in one step, for a login: `rehash` is a new hash
   * to store when the password matched but the stored hash is outdated, else null.
   */
  async verifyAndRehash(
    password: string,
    hash: string | null | undefined,
  ): Promise<{ valid: boolean; rehash: string | null }> {
    if (!(await this.verify(password, hash))) return { valid: false, rehash: null };

    return {
      valid: true,
      rehash: typeof hash === 'string' && this.needsRehash(hash) ? await this.hash(password) : null,
    };
  }
}
