/** `new URL()`, or undefined where it throws (URL.canParse is missing from older browsers). */
function parse(url: string, base?: string): URL | undefined {
  try {
    return new URL(url, base);
  } catch {
    return undefined;
  }
}

/**
 * The base URL as an absolute http(s) URL. A relative one ('/api', '') resolves against the
 * page's origin in a browser; elsewhere, or on an opaque origin, it is an error raised when the
 * client is created. So is another scheme, as in 'localhost:3000'.
 */
export function resolveBaseUrl(baseUrl: string | URL): URL {
  const given = String(baseUrl);
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
  const url = parse(given) ?? (origin ? parse(given, origin) : undefined);

  if (!url)
    throw new TypeError(
      `bunavel/client: "${given}" is not an absolute URL (relative ones need a page origin)`,
    );

  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new TypeError(`bunavel/client: "${given}" is not an http or https URL`);

  return url;
}
