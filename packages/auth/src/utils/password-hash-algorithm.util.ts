import { ARGON2_PREFIX, BCRYPT_PREFIX } from '../auth.constants';
import type { PasswordAlgorithm } from '../interfaces/passwords-options.interface';

/** The algorithm a stored hash names in its prefix, or null if it isn't one Bun.password verifies (e.g. scrypt). */
export function passwordHashAlgorithm(hash: string): PasswordAlgorithm | null {
  const argon2 = ARGON2_PREFIX.exec(hash);

  if (argon2) return argon2[1] as PasswordAlgorithm;

  return BCRYPT_PREFIX.test(hash) ? 'bcrypt' : null;
}
