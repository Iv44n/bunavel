/** Cookie attributes for SignedCookies.set() (Bun's CookieInit without name and value). */
export type SignedCookieInit = Omit<Bun.CookieInit, 'name' | 'value'>;

export interface SignedCookiesOptions {
  /**
   * HMAC keys, newest first: the first signs, every one verifies. To rotate, put the new key
   * first and drop the oldest once its cookies have expired. Each at least 32 characters.
   */
  keys: string | string[];
  /** HMAC hash (default `'sha256'`). */
  algorithm?: 'sha256' | 'sha384' | 'sha512';
  /**
   * Attributes for set() and delete(), over the secure defaults: `httpOnly: true`,
   * `sameSite: 'lax'`, `path: '/'`, and `secure` when NODE_ENV is 'production'.
   */
  defaults?: SignedCookieInit;
}
