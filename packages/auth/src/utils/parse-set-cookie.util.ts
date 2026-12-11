/**
 * Bun.Cookie.parse keeps the value percent-encoded while CookieMap encodes it
 * again on output, which would double-encode Better Auth's signed token (and
 * log the user out on the next request). Decode once so it round-trips exactly.
 */
export function parseSetCookie(line: string): Bun.Cookie {
  const cookie = Bun.Cookie.parse(line);

  try {
    cookie.value = decodeURIComponent(cookie.value);
  } catch {
    // Not valid percent-encoding: keep it as-is.
  }

  return cookie;
}
