/** A URL the client will fetch: http or https only (not `file:`, `data:` or `s3:`). */
export function checkHttpUrl(url: URL, what: string): URL {
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new TypeError(`${what}: only http and https URLs are allowed, got '${url.protocol}'`);

  return url;
}
