/**
 * The base URL joined with a filled path, keeping the base's own path and query: 'https://x/api'
 * + '/users' → 'https://x/api/users' (where `new URL('/users', base)` would drop '/api'). The
 * call's query is appended to the base's.
 */
export function buildUrl(
  base: URL,
  path: string,
  query: Readonly<Record<string, unknown>> | undefined,
): URL {
  const url = new URL(base);

  url.hash = '';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${path === '/' ? '' : path}` || '/';

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;

    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) url.searchParams.append(key, String(item));
    }
  }

  return url;
}
