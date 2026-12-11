/** Give a plain Request the two fields Bun adds to routed requests; returns its cookie map. */
export function withRouteFields(request: Request, params: Record<string, string>): Bun.CookieMap {
  const cookies = new Bun.CookieMap(request.headers.get('cookie') ?? '');

  Object.defineProperties(request, {
    params: { value: params, configurable: true },
    cookies: { value: cookies, configurable: true },
  });

  return cookies;
}
