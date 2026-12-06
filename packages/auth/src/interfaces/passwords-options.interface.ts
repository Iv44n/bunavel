/** The algorithms Bun.password produces and verifies. */
export type PasswordAlgorithm = 'argon2id' | 'argon2i' | 'argon2d' | 'bcrypt';

/**
 * How new hashes are made, in Bun.password's own shape. Default: argon2id with
 * Bun's defaults (memoryCost 65536 KiB, timeCost 2). bcrypt: `{ algorithm: 'bcrypt', cost: 12 }`.
 */
export type PasswordHashOptions =
  | { algorithm?: 'argon2id' | 'argon2i' | 'argon2d'; memoryCost?: number; timeCost?: number }
  | { algorithm: 'bcrypt'; cost?: number };

/**
 * Verifies hashes Bun.password can't (a previous scheme's, such as scrypt).
 * Hashes it accepts report `needsRehash`, so they're replaced on the next login.
 */
export type LegacyPasswordVerifier = (password: string, hash: string) => boolean | Promise<boolean>;

export type PasswordsOptions = PasswordHashOptions & {
  /** Without one, verifying a hash that isn't argon2 or bcrypt throws. */
  fallback?: LegacyPasswordVerifier;
};
