/** Bun.serve turns ctx.cookies.set()/delete() into Set-Cookie headers on routes; do the same elsewhere. */
export function withCookies(response: Response, cookies: Bun.CookieMap): Response {
  const setCookies = cookies.toSetCookieHeaders();

  if (setCookies.length === 0) return response;

  const headers = new Headers(response.headers);

  for (const c of setCookies) headers.append('set-cookie', c);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
