/** A request path under a static prefix, checked and decoded. @internal */
export interface StaticPath {
  /** The URL path, normalized as the client would see it. */
  pathname: string;
  /** Decoded segments after the prefix; a trailing slash leaves a final ''. */
  names: string[];
}

/**
 * The decoded segments of `rawUrl` under `prefix`, or undefined when the path must not be
 * served: not under the prefix, '.'/'..' or empty segments, an encoded '/', '\\' or NUL,
 * or a dotfile ('.env', '.git'), as with Express's default.
 * @internal
 */
export function parseStaticPath(rawUrl: string, prefix: string): StaticPath | undefined {
  let url: URL;

  try {
    // Relative when Bun got no usable Host header (HTTP/1.0, 'Host: a b').
    url = new URL(rawUrl, 'http://localhost');
  } catch {
    return undefined;
  }

  // Bun leaves req.url relative and un-normalized when it got no usable Host. Serve only
  // what the path literally says: '/x/../private' must not become '/private' here while
  // middleware matched the raw path.
  if (rawUrl.startsWith('/') && rawUrl.split(/[?#]/, 1)[0] !== url.pathname) return undefined;

  if (!url.pathname.startsWith(`${prefix}/`)) return undefined;

  const parts = url.pathname.slice(prefix.length + 1).split('/');
  const names: string[] = [];

  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]!;

    if (seg === '' && i !== parts.length - 1) return undefined;

    // An encoded separator or NUL would let one segment name a path elsewhere.
    if (/%(2f|5c|00)/i.test(seg)) return undefined;

    let name: string;

    try {
      name = decodeURIComponent(seg);
    } catch {
      return undefined;
    }

    if (name.startsWith('.') || name.includes('\0') || name.includes('\\')) return undefined;

    names.push(name);
  }

  return { pathname: url.pathname, names };
}

/**
 * The cache key for a request URL: its path as sent (no query), marked relative or
 * absolute, since parseStaticPath() treats a relative URL more strictly. Two URLs with the
 * same key always parse the same way.
 * @internal
 */
export function staticPathKey(rawUrl: string): string {
  if (rawUrl.startsWith('/')) return `r${rawUrl.split(/[?#]/, 1)[0]}`;

  const scheme = rawUrl.indexOf('://');
  const start = rawUrl.indexOf('/', scheme === -1 ? 0 : scheme + 3);

  if (start === -1) return 'a/';

  let end = rawUrl.indexOf('?', start);
  const hash = rawUrl.indexOf('#', start);

  if (end === -1 || (hash !== -1 && hash < end)) end = hash;

  return `a${end === -1 ? rawUrl.slice(start) : rawUrl.slice(start, end)}`;
}

/** The query string of a URL, '?' included ('' when there is none). @internal */
export function searchOf(rawUrl: string): string {
  const q = rawUrl.indexOf('?');

  if (q === -1) return '';

  const hash = rawUrl.indexOf('#', q);

  return hash === -1 ? rawUrl.slice(q) : rawUrl.slice(q, hash);
}
