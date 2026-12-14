/** A user as stored: nothing in it can be read without a key, or reversed. */
export interface UserRow {
  id: string;
  /** Bun.password hash (argon2id; older rows may still be bcrypt). */
  passwordHash: string;
  /** AES-256-GCM token, bound to the row by its id as additional data. */
  email: string;
  /** HMAC of the normalized email: lets us find a row by email without decrypting every row. */
  emailIndex: string;
  /** AES-256-GCM token of the tax id, also bound to the row. */
  taxId: string;
}

/** What the API shows. */
export interface UserView {
  id: string;
  email: string;
  taxId: string;
}
