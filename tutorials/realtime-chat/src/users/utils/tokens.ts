/** 32 random bytes, URL-safe: for session tokens and connection tickets. */
export function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}

/** What the server stores instead of the token itself. */
export function sha256(value: string): string {
  return new Bun.CryptoHasher('sha256').update(value).digest('hex');
}

/** The token of an `Authorization: Bearer <token>` header. */
export function bearerToken(headers: Headers): string | undefined {
  const value = headers.get('authorization');

  return value?.startsWith('Bearer ') ? value.slice('Bearer '.length) : undefined;
}
