/** The token of an `Authorization: Bearer <token>` header. */
export function bearerToken(headers: Headers): string | undefined {
  const value = headers.get('authorization');

  return value?.startsWith('Bearer ') ? value.slice('Bearer '.length) : undefined;
}
