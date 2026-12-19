// RFC 6750 section 2.1: "Bearer" 1*SP b64token, the scheme compared case-insensitively.
const BEARER = /^Bearer +([A-Za-z0-9\-._~+/]+=*) *$/i;

/** The token in an `Authorization: Bearer <token>` header; undefined for any other value. @internal */
export function bearerToken(authorization: string | null): string | undefined {
  return authorization === null ? undefined : BEARER.exec(authorization)?.[1];
}
