import { type Dirent, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { StaticDef } from './static.interface';
import { weakEtag } from './static-response';

/** A file Bun can serve itself: the URL it answers (as a client writes it) and its headers. */
export interface NativeFile {
  url: string;
  /** Under the configured directory, not resolved: a re-pointed directory symlink is followed. */
  file: string;
  /** Where `file` resolved at the scan; it resolving elsewhere later means a symlink was swapped in. */
  real: string;
  size: number;
  mtimeMs: number;
  headers: Record<string, string>;
}

/** Whether a registered file no longer looks as it did when scanned (changed, gone, or now a symlink). */
export function hasDrifted(f: NativeFile): boolean {
  try {
    if (realpathSync(f.file) !== f.real) return true;
    const st = statSync(f.file);
    return !st.isFile() || st.size !== f.size || st.mtimeMs !== f.mtimeMs;
  } catch {
    return true;
  }
}

/** Limits on one scan: files registered, and directories read to find them. */
export interface ScanLimits {
  maxFiles: number;
  maxDirs: number;
}

/** Files registered natively per directory by default; the rest are served from JavaScript. */
export const MAX_NATIVE_FILES = 1024;
/** Directories read per scan, so a deep tree can't stall boot. */
export const MAX_SCANNED_DIRS = 1000;

/** Characters a URL path segment may hold as-is (RFC 3986 pchar), except '*' and ':' (Bun route syntax). */
const PLAIN = /^[A-Za-z0-9\-._~!$&'()+,;=@]$/;

/**
 * The route key segment for a file name: written as a browser sends it, other characters
 * percent-encoded (UTF-8, uppercase hex). Bun matches routes on the raw path, so a request
 * spelled differently ('%40' for '@', lowercase hex) misses the native route and is served
 * from JavaScript instead.
 */
export function urlSegment(name: string): string {
  let out = '';
  for (const ch of name) out += PLAIN.test(ch) ? ch : encodeURIComponent(ch);
  return out;
}

/**
 * The headers Bun's JavaScript path would send for this file, so both paths answer alike:
 * the weak ETag, revalidation on every use, and for application/octet-stream the
 * Content-Disposition Bun adds to file responses (which it leaves out for a name holding
 * '"'). Undefined for a file that must stay in JavaScript: an octet-stream name outside
 * printable ASCII, which Bun writes as raw UTF-8 that Headers can't carry.
 */
function nativeHeaders(name: string, size: number, mtimeMs: number, type: string) {
  const headers: Record<string, string> = {
    'cache-control': 'public, max-age=0',
    etag: weakEtag(size, mtimeMs),
  };
  if (type === 'application/octet-stream') {
    if (!/^[\x20-\x7e]*$/.test(name)) return undefined;
    if (!name.includes('"')) headers['content-disposition'] = `filename="${name}"`;
  }
  return headers;
}

/**
 * The regular files under `def.dir` that serveStatic() would serve, breadth first and in
 * name order, each with its URL and headers: dotfiles and dot-directories are skipped, as
 * are symlinks (served from JavaScript, which checks them per lookup) and names with '*'
 * (a Bun wildcard) or '\\'. A directory holding index.html also answers at `dir/`.
 * `truncated` says a limit cut the scan short.
 * @internal
 */
export function scanNativeFiles(
  def: StaticDef,
  limits: ScanLimits = { maxFiles: MAX_NATIVE_FILES, maxDirs: MAX_SCANNED_DIRS },
): { files: NativeFile[]; truncated: boolean } {
  const files: NativeFile[] = [];
  let root: string;
  try {
    root = realpathSync(def.dir);
  } catch {
    return { files, truncated: false };
  }
  const queue: Array<{ dir: string; real: string; url: string }> = [
    { dir: def.dir, real: root, url: def.prefix },
  ];
  let truncated = false;
  const add = (file: NativeFile) => {
    if (files.length < limits.maxFiles) files.push(file);
    else truncated = true;
  };
  for (let i = 0; i < queue.length && !truncated; i++) {
    if (i >= limits.maxDirs) {
      truncated = true;
      break;
    }
    const { dir, real, url } = queue[i]!;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const name = entry.name;
      if (name.startsWith('.') || name.includes('*') || name.includes('\\')) continue;
      const path = join(dir, name);
      const at = `${url}/${urlSegment(name)}`;
      if (entry.isDirectory()) {
        queue.push({ dir: path, real: join(real, name), url: at });
        continue;
      }
      if (!entry.isFile()) continue; // symlinks, sockets, devices
      const st = statSync(path, { throwIfNoEntry: false });
      if (!st?.isFile()) continue;
      const headers = nativeHeaders(name, st.size, st.mtimeMs, Bun.file(path).type);
      if (headers === undefined) continue;
      const file = {
        file: path,
        real: join(real, name),
        size: st.size,
        mtimeMs: st.mtimeMs,
        headers,
      };
      add({ url: at, ...file });
      if (name === 'index.html') add({ url: `${url}/`, ...file });
    }
  }
  return { files, truncated };
}
