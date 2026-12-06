import type { PasswordHashOptions } from './interfaces/passwords-options.interface';
import { Passwords } from './passwords.service';

const defaults = new Passwords();

/** Hash with Bun.password (argon2id by default). */
export function hashPassword(password: string, options?: PasswordHashOptions): Promise<string> {
  return (options ? new Passwords(options) : defaults).hash(password);
}

/** Verify an argon2 or bcrypt hash. See Passwords.verify. */
export function verifyPassword(
  password: string,
  hash: string | null | undefined,
): Promise<boolean> {
  return defaults.verify(password, hash);
}

/** Was this hash made with other settings than `options` (default: argon2id with Bun's defaults)? */
export function needsRehash(hash: string, options?: PasswordHashOptions): boolean {
  return (options ? new Passwords(options) : defaults).needsRehash(hash);
}
