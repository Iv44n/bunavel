/** A random, URL-safe secret: 32 bytes from the system's CSPRNG. */
export function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}

/**
 * The SHA-256 of a token, as stored in the database. Only the hash is kept, so a leaked table
 * doesn't hand out working sessions or invitations.
 */
export function hashToken(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}
