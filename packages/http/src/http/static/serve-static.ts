import { statSync } from 'node:fs';
import type { DirWatcher } from './dir-watcher';
import { isEmbeddedPath } from './static-def';
import type { StaticDef } from './static.interface';
import { staticFiles } from './static-file-tag';
import { StaticLookup, type StaticTarget } from './static-lookup';
import { parseStaticPath, searchOf, staticPathKey } from './static-path';
import {
  conditionalStatus,
  embeddedResponse,
  type FileHeaders,
  fileHeaders,
  hashStream,
} from './static-response';

/** Serves one static directory: a Response, or undefined for the 404 handling. @internal */
export type StaticHandler = (req: Request) => Response | undefined | Promise<Response | undefined>;

type FileTarget = StaticTarget & { kind: 'file' };

/**
 * Serves `def.dir` for one request: a Response, or undefined when there is no such file
 * (the caller answers 404). GET and HEAD only. Refuses '.'/'..' and empty segments, an
 * encoded '/', '\\' or NUL, dotfiles (also when reached through a symlink), and anything
 * resolving outside the directory. A directory without a trailing slash redirects; with one
 * it serves index.html. Sends a weak ETag and Last-Modified and answers conditional
 * requests as Bun does for natively served files; Bun handles Range for file bodies.
 *
 * Lookups are cached per path while `watcher` reports no change (see StaticLookup). A cached
 * file is checked with one stat() per request, so a file changed or deleted before the
 * watcher reports it is looked up again rather than served stale (or failing mid-response).
 */
export function serveStatic(def: StaticDef, watcher?: DirWatcher): StaticHandler {
  // Embedded files: no symlinks to resolve, and a content hash stands in for the mtime
  // (always 0), so a rebuilt binary with a changed file still gets a new ETag.
  const embedded = isEmbeddedPath(def.dir);
  const lookup = new StaticLookup(def.dir, embedded, embedded ? undefined : watcher);
  const headersOf = new WeakMap<FileTarget, FileHeaders>();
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

  /** The cached target still describes the file on disk. */
  const current = (t: FileTarget): boolean => {
    if (embedded) return true;

    const st = statSync(t.file, { throwIfNoEntry: false });

    return st !== undefined && st.isFile() && st.size === t.size && st.mtimeMs === t.mtimeMs;
  };

  const send = (req: Request, t: FileTarget, h: FileHeaders): Response => {
    const status = conditionalStatus(req, h);

    if (status !== undefined) return new Response(null, { status, headers: h.headers });

    if (embedded) return embeddedResponse(req, Bun.file(t.file), t.size, h.etag, h.headers);

    const res = new Response(Bun.file(t.file), { headers: h.headers });

    if (staticFiles.on) staticFiles.of.set(res, t);

    return res;
  };

  type Out = Response | undefined | Promise<Response | undefined>;

  const respond = (req: Request, key: string, t: StaticTarget | undefined): Out => {
    if (t === undefined) return undefined;

    if (t.kind === 'redirect') {
      // The key is the path as sent, after its 'r'/'a' marker.
      const location = `${key.slice(1)}/${searchOf(req.url)}`;

      return new Response(null, { status: 301, headers: { location } });
    }

    const h = headersOf.get(t);

    if (h !== undefined) return send(req, t, h);

    if (!embedded) {
      const fresh = fileHeaders(t.type, t.size, t.mtimeMs);

      headersOf.set(t, fresh);

      return send(req, t, fresh);
    }

    // A strong ETag for embedded files: it hashes the exact bytes, so it can also validate If-Range.
    return contentHash(t.file).then(
      (hash) => {
        const strong = fileHeaders(t.type, t.size, t.mtimeMs, `"${t.size.toString(16)}-${hash}"`);

        headersOf.set(t, strong);

        return send(req, t, strong);
      },
      () => undefined,
    );
  };

  // Synchronous (no promise) for a cached path, the common case.
  return (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return undefined;

    const key = staticPathKey(req.url);
    const cached = lookup.cached(key);

    if (cached === null) return undefined;

    if (cached !== undefined) {
      if (cached.kind !== 'file' || current(cached)) return respond(req, key, cached);

      lookup.forget(key);
    }

    const path = parseStaticPath(req.url, def.prefix);

    if (path === undefined) return undefined;

    const trailing = path.names[path.names.length - 1] === '';

    return lookup.lookup(key, path.names, trailing).then((t) => respond(req, key, t));
  };
}
