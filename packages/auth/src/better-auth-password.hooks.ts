import type { BetterAuthPasswordHooks } from './interfaces/better-auth-password-hooks.interface';
import type {
  LegacyPasswordVerifier,
  PasswordHashOptions,
} from './interfaces/passwords-options.interface';
import { Passwords } from './passwords.service';
import { passwordHashAlgorithm } from './utils/password-hash-algorithm.util';

/**
 * Better Auth's password hashing on Bun.password (argon2id by default):
 *
 *   betterAuth({ emailAndPassword: { enabled: true, password: bunPassword() } })
 *
 * New and changed passwords get argon2id (or bcrypt) hashes. Hashes Bun.password
 * can't verify, such as Better Auth's default scrypt ones, go to Better Auth's
 * own verifier, so existing users keep signing in and move to argon2id when they
 * next set, change or reset their password. Passwords are NFKC-normalized like
 * Better Auth's default, so the same input matches across keyboards and OSes;
 * when the normalized form fails, the raw input is tried too, for argon2/bcrypt
 * hashes made without normalization (imported, or from Passwords.hash).
 * Pass `fallback` to verify another legacy scheme instead.
 */
export function bunPassword(
  options: PasswordHashOptions & { fallback?: LegacyPasswordVerifier } = {},
): BetterAuthPasswordHooks {
  const { fallback = betterAuthVerify, ...hashOptions } = options;
  const passwords = new Passwords(hashOptions);

  return {
    hash: (password) => passwords.hash(password.normalize('NFKC')),
    async verify({ hash, password }) {
      // A missing hash (OAuth-only user) is a no, not an error or a fallback call.
      if (
        typeof hash !== 'string' ||
        hash === '' ||
        typeof password !== 'string' ||
        password === ''
      )
        return false;

      if (passwordHashAlgorithm(hash) !== null) {
        const normalized = password.normalize('NFKC');

        if (await passwords.verify(normalized, hash)) return true;

        // Hashes imported from elsewhere, or made with Passwords/hashPassword, are of the raw input.
        return normalized !== password && passwords.verify(password, hash);
      }

      // The fallback gets the password as typed: Better Auth's verifier normalizes it itself.
      return (await fallback(password, hash)) === true;
    },
  };
}

type HashVerifier = (data: { hash: string; password: string }) => Promise<boolean>;
let defaultVerifier: Promise<HashVerifier> | undefined;

/** Better Auth's default (scrypt) verifier, loaded on first use so better-auth stays optional. */
async function betterAuthVerify(password: string, hash: string): Promise<boolean> {
  defaultVerifier ??= import('better-auth/crypto').then((mod: unknown): HashVerifier => {
    const verify =
      typeof mod === 'object' && mod !== null && 'verifyPassword' in mod
        ? mod.verifyPassword
        : undefined;

    if (typeof verify !== 'function')
      throw new Error('bunPassword: better-auth/crypto has no verifyPassword export');

    return async (data) => (await verify(data)) === true;
  });
  // A failed load isn't cached: the next legacy verify tries again.
  defaultVerifier.catch(() => {
    defaultVerifier = undefined;
  });

  return (await defaultVerifier)({ hash, password });
}
