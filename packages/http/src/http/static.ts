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
 * Files embedded in a `bun build --compile` executable (`--asset ./public`) live under
 * `/$bunfs/` (`B:\~BUN\` on Windows). Bun's realpath() fails there and every mtime is 0,
 * but embedded trees hold no symlinks and never change while the process runs.
 * @internal
 */
export function isEmbeddedPath(path: string): boolean {
  // Only inside a compiled executable: on disk, '/$bunfs' would be an ordinary directory.
  if (!Bun.isStandaloneExecutable) return false;
  return path.startsWith('/$bunfs/') || /^B:[\\/]~BUN[\\/]/.test(path);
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
  // Embedded files: no symlinks to resolve, and a content hash stands in for the mtime
  // (always 0), so a rebuilt binary with a changed file still gets a new ETag.
  const embedded = isEmbeddedPath(def.dir);
  const real = (p: string): Promise<string> => (embedded ? Promise.resolve(p) : realpath(p));
  // One hashing run per file, shared by concurrent first requests. Embedded files never
  // change while the process runs, so the result is cached for good.
  const hashes = new Map<string, Promise<string>>();
  const contentHash = (file: string): Promise<string> => {
    let hash = hashes.get(file);
    if (!hash) {
      hash = hashStream(Bun.file(file).stream());
      hashes.set(file, hash);
      hash.catch(() => hashes.delete(file)); // retry on the next request
    }
    return hash;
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
    let etag: string;
    let modified: Date | undefined;
    try {
      // Resolved per request: a directory created, or a symlink re-pointed, after boot works.
      const root = await real(def.dir);
      // Inside the directory, and no dotfile on the way (a symlink may point at one).
      const inside = (p: string) =>
        (p === root || p.startsWith(root + sep)) &&
        !p
          .slice(root.length + 1)
          .split(sep)
          .some((part) => part.startsWith('.'));
      requested = resolve(root, ...decoded);
      file = await real(requested);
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
        file = await real(requested);
        if (!(await exactNames(root, [...names, 'index.html']))) {
          return undefined;
        }
        if (!inside(file)) return undefined;
        info = await stat(file);
      } else if (url.pathname.endsWith('/')) {
        return undefined; // a file never has a trailing slash
      }
      if (!info.isFile()) return undefined;
      if (embedded) {
        // A strong ETag: it hashes the exact bytes, so it can also validate If-Range.
        etag = `"${info.size.toString(16)}-${await contentHash(file)}"`;
      } else {
        etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
        modified = new Date(Math.floor(info.mtimeMs / 1000) * 1000);
      }
    } catch {
      return undefined;
    }
    const headers: Record<string, string> = {
      etag,
      // Revalidate every time (like serve-static's max-age=0), so a deploy is seen at once.
      'cache-control': 'public, max-age=0',
      // From the name requested, not a symlink target's ('data.json' → 'data.abc').
      'content-type': Bun.file(requested).type,
    };
    // Embedded files have no real mtime, so they send no Last-Modified and only ETags revalidate.
    if (modified) headers['last-modified'] = modified.toUTCString();
    const ifNoneMatch = req.headers.get('if-none-match');
    const ifModifiedSince = req.headers.get('if-modified-since');
    const fresh =
      ifNoneMatch !== null
        ? // Weak comparison (RFC 9110 13.1.2): W/"x" matches "x".
          ifNoneMatch.split(',').some((t) => {
            const tag = t.trim();
            return tag === '*' || tag.replace(/^W\//, '') === etag.replace(/^W\//, '');
          })
        : modified !== undefined &&
          ifModifiedSince !== null &&
          Date.parse(ifModifiedSince) >= modified.getTime();
    if (fresh) return new Response(null, { status: 304, headers });
    // Bun answers Range requests itself for files on disk, but an embedded file is an
    // in-memory Blob that it serves whole, so ranges are handled here.
    if (embedded) return embeddedResponse(req, Bun.file(file), info.size, etag, headers);
    return new Response(Bun.file(file), { headers });
  };
}

async function hashStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  for await (const chunk of stream) hasher.update(chunk);
  return hasher.digest('hex').slice(0, 32);
}

/**
 * A single byte range (`bytes=a-b`, `bytes=a-`, `bytes=-n`) for a file of `size` bytes:
 * `[start, end]` inclusive, `'unsatisfiable'` (416), or undefined to serve the whole file
 * (no header, a syntax error, or several ranges, which RFC 9110 lets a server ignore).
 * @internal
 */
export function parseRange(
  header: string | null,
  size: number,
): [number, number] | 'unsatisfiable' | undefined {
  if (header === null) return undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return undefined;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return [Math.max(0, size - suffix), size - 1];
  }
  const start = Number(m[1]);
  if (m[2] !== '' && Number(m[2]) < start) return undefined; // invalid: ignore the header
  if (start >= size) return 'unsatisfiable';
  return [start, m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)];
}

function embeddedResponse(
  req: Request,
  blob: Blob,
  size: number,
  etag: string,
  headers: Record<string, string>,
): Response {
  headers['accept-ranges'] = 'bytes';
  // If-Range: the range only applies while the client's copy is current. Embedded files send
  // no Last-Modified, so only an exact (strong) ETag qualifies; a date never does.
  const ifRange = req.headers.get('if-range');
  const range =
    req.method === 'GET' && (ifRange === null || ifRange.trim() === etag)
      ? parseRange(req.headers.get('range'), size)
      : undefined;
  if (range === undefined) return new Response(blob, { headers });
  if (range === 'unsatisfiable') {
    headers['content-range'] = `bytes */${size}`;
    return new Response(null, { status: 416, headers });
  }
  const [start, end] = range;
  headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}
