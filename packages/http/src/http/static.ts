import { statSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

export interface StaticAssetsOptions {
  /** URL prefix to serve under (default `'/'`: any GET no route claims). */
  prefix?: string;
}

/** @internal A useStaticAssets() registration. */
export interface StaticDef {
  /** Route key: `'/static/*'`; undefined for the root prefix (served from the 404 handler). */
  key: string | undefined;
  prefix: string;
  dir: string;
}

export function staticDef(dir: string, options: StaticAssetsOptions = {}): StaticDef {
  const raw = options.prefix ?? '/';
  // URL-safe ASCII only: Bun routes on the raw (encoded) path.
  if (!/^\/[A-Za-z0-9\-._~/]*$/.test(raw) || raw.includes('//') || /\/\.{1,2}(\/|$)/.test(raw)) {
    throw new Error(
      `useStaticAssets('${dir}', { prefix: '${raw}' }): prefix must be a plain path like '/static'`,
    );
  }
  const prefix = raw.replace(/\/+$/, '');
  const root = resolve(dir);
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {
    // reported below
  }
  if (!isDir) throw new Error(`useStaticAssets('${dir}'): ${root} is not a directory`);
  return { key: prefix === '' ? undefined : `${prefix}/*`, prefix, dir: root };
}

/**
 * Serves `def.dir` for one request: a Response, or undefined when there is no such file
 * (the caller answers 404). GET and HEAD only. Refuses '.'/'..' and empty segments, an
 * encoded '/', '\\' or NUL, dotfiles (also when reached through a symlink), and anything
 * resolving outside the directory. A directory without a trailing slash redirects; with one
 * it serves index.html. Sends Last-Modified and a weak ETag and answers 304s; Bun handles
 * Range requests for file bodies.
 */
export function serveStatic(def: StaticDef): (req: Request) => Promise<Response | undefined> {
  // Every segment must match a real name exactly: on a case-insensitive filesystem (macOS,
  // Windows, a mounted volume, casefold dirs) '/PRIVATE/x' would otherwise open 'private/x'
  // while middleware matched case-sensitively. Byte-exact, so an NFD/NFC respelling can't
  // dodge a non-ASCII middleware pattern either. Listings are cached for a second.
  const listings = new Map<string, { at: number; names: Set<string> }>();
  const read = async (dir: string) => {
    const hit = { at: Date.now(), names: new Set(await readdir(dir)) };
    if (listings.size > 1000) listings.clear();
    listings.set(dir, hit);
    return hit;
  };
  const has = async (dir: string, name: string): Promise<boolean> => {
    const cached = listings.get(dir);
    // Only a positive hit is trusted: a miss re-reads, so a file written a moment ago is found.
    if (cached && Date.now() - cached.at <= 1000 && cached.names.has(name)) return true;
    return (await read(dir)).names.has(name);
  };
  const exactNames = async (dir: string, names: string[]): Promise<boolean> => {
    let at = dir;
    for (const name of names) {
      if (!(await has(at, name))) return false;
      at = resolve(at, name);
    }
    return true;
  };
  return async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return undefined;
    let url: URL;
    try {
      // Relative when Bun got no usable Host header (HTTP/1.0, 'Host: a b').
      url = new URL(req.url, 'http://localhost');
    } catch {
      return undefined;
    }
    // Bun leaves req.url relative and un-normalized when it got no usable Host. Serve only
    // what the path literally says: '/x/../private' must not become '/private' here while
    // middleware matched the raw path.
    if (req.url.startsWith('/') && req.url.split(/[?#]/, 1)[0] !== url.pathname) return undefined;
    if (!url.pathname.startsWith(`${def.prefix}/`)) return undefined;
    const parts = url.pathname.slice(def.prefix.length + 1).split('/');
    const decoded: string[] = [];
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
      // Dotfiles ('.env', '.git') and '.'/'..' are never served, as with Express's default.
      if (name.startsWith('.') || name.includes('\0') || name.includes('\\')) return undefined;
      decoded.push(name);
    }
    let file: string;
    let requested: string;
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      // Resolved per request: a directory created, or a symlink re-pointed, after boot works.
      const root = await realpath(def.dir);
      // Inside the directory, and no dotfile on the way (a symlink may point at one).
      const inside = (p: string) =>
        (p === root || p.startsWith(root + sep)) &&
        !p
          .slice(root.length + 1)
          .split(sep)
          .some((part) => part.startsWith('.'));
      requested = resolve(root, ...decoded);
      file = await realpath(requested);
      const names = decoded.filter((n) => n !== '');
      if (!(await exactNames(root, names))) {
        return undefined;
      }
      if (!inside(file)) return undefined;
      info = await stat(file);
      if (info.isDirectory()) {
        if (!url.pathname.endsWith('/')) {
          return new Response(null, {
            status: 301,
            headers: { location: `${url.pathname}/${url.search}` },
          });
        }
        requested = resolve(requested, 'index.html');
        file = await realpath(requested);
        if (!(await exactNames(root, [...names, 'index.html']))) {
          return undefined;
        }
        if (!inside(file)) return undefined;
        info = await stat(file);
      } else if (url.pathname.endsWith('/')) {
        return undefined; // a file never has a trailing slash
      }
      if (!info.isFile()) return undefined;
    } catch {
      return undefined;
    }
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const modified = new Date(Math.floor(info.mtimeMs / 1000) * 1000);
    const headers = {
      etag,
      'last-modified': modified.toUTCString(),
      // Revalidate every time (like serve-static's max-age=0), so a deploy is seen at once.
      'cache-control': 'public, max-age=0',
      // From the name requested, not a symlink target's ('data.json' → 'data.abc').
      'content-type': Bun.file(requested).type,
    };
    const ifNoneMatch = req.headers.get('if-none-match');
    const ifModifiedSince = req.headers.get('if-modified-since');
    const fresh =
      ifNoneMatch !== null
        ? ifNoneMatch.split(',').some((t) => t.trim() === etag || t.trim() === '*')
        : ifModifiedSince !== null && Date.parse(ifModifiedSince) >= modified.getTime();
    if (fresh) return new Response(null, { status: 304, headers });
    return new Response(Bun.file(file), { headers });
  };
}
