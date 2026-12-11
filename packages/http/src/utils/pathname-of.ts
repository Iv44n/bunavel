/** The path of an absolute URL by slicing: Bun builds req.url from an unvalidated Host header. */
export function pathnameOf(url: string): string {
  // Bun hands back a relative URL when Host is empty or malformed: never look for a scheme then.
  const scheme = url.startsWith('/') ? -1 : url.indexOf('://');
  const start = url.indexOf('/', scheme === -1 ? 0 : scheme + 3);

  if (start === -1) return '/';

  let end = url.length;

  for (const c of ['?', '#']) {
    const at = url.indexOf(c, start);

    if (at !== -1 && at < end) end = at;
  }

  return url.slice(start, end);
}
