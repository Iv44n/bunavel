import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  MAX_SOURCE_FILE_BYTES,
  SOURCE_CACHE_CHARS,
  SOURCE_CACHE_SIZE,
  SOURCE_EXTENSIONS,
  SOURCE_STAT_TTL_MS,
} from './errors.constants';
import { SourceMap } from './source-map';

interface Entry<V> {
  value: V;
  path: string;
  /** The file's size and mtime when read. */
  version: string;
  /** When the version was last checked (performance.now()). */
  checkedAt: number;
  /** Characters held, for the cache's total. */
  chars: number;
}

/**
 * Source files and maps read for source context, by root and path (what one app's root
 * allows another's may not), least recently used first. An
 * entry holds while the file's size and mtime don't change (checked at most every
 * SOURCE_STAT_TTL_MS), so code reloaded in place (`bun --hot`) isn't shown from its old
 * text. A file that can't be read is remembered as such until it changes. Bounded by
 * entries and by characters held.
 */
class SourceCache<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private chars = 0;

  get(key: string): V | undefined {
    const entry = this.entries.get(key);

    if (!entry) return undefined;

    const now = performance.now();

    if (now - entry.checkedAt > SOURCE_STAT_TTL_MS) {
      if (versionOf(entry.path) !== entry.version) {
        this.delete(key);

        return undefined;
      }

      entry.checkedAt = now;
    }

    // Moved to the newest end.
    this.entries.delete(key);
    this.entries.set(key, entry);

    return entry.value;
  }

  set(key: string, path: string, value: V, chars: number): V {
    this.delete(key);
    this.entries.set(key, {
      value,
      path,
      version: versionOf(path),
      checkedAt: performance.now(),
      chars,
    });
    this.chars += chars;

    while (this.entries.size > SOURCE_CACHE_SIZE || this.chars > SOURCE_CACHE_CHARS) {
      const oldest = this.entries.keys().next().value;

      if (oldest === undefined || oldest === key) break;

      this.delete(oldest);
    }

    return value;
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);

    if (!entry) return;

    this.chars -= entry.chars;
    this.entries.delete(key);
  }
}

const files = new SourceCache<string[] | null>();
const maps = new SourceCache<SourceMap | null>();

/** A file's size and mtime, or `missing`. */
function versionOf(path: string): string {
  try {
    const stat = statSync(path);

    return stat.isFile() ? `${stat.size}:${stat.mtimeMs}` : 'missing';
  } catch {
    return 'missing';
  }
}

/**
 * Whether a path may be read for source context: under `root` once symlinks are resolved,
 * no part of it a dotfile or dot directory (`.env`, `.git/`), and named like `pattern`. A
 * stack is text an error can shape, so a frame alone never decides what's read.
 */
function readable(path: string, root: string, pattern: RegExp): boolean {
  if (!isAbsolute(path) || !pattern.test(path)) return false;

  let real: string;

  try {
    real = realpathSync(path);
  } catch {
    return false;
  }

  const rel = relative(root, real);

  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false;

  return !rel.split(sep).some((part) => part.startsWith('.'));
}

/** The text of a file, or undefined when it's missing, unreadable or too large. */
function readText(path: string): string | undefined {
  try {
    const stat = statSync(path);

    if (!stat.isFile() || stat.size > MAX_SOURCE_FILE_BYTES) return undefined;

    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** The lines of a code file under `root`; undefined when it can't or mustn't be read. */
export function readSourceLines(path: string, root: string): string[] | undefined {
  const key = `${root}\0${path}`;
  const cached = files.get(key);

  if (cached !== undefined) return cached ?? undefined;

  const text = readable(path, root, SOURCE_EXTENSIONS) ? readText(path) : undefined;

  return files.set(key, path, text?.split(/\r?\n/) ?? null, text?.length ?? 0) ?? undefined;
}

/** The `//# sourceMappingURL=` comment's value, in `tail` (the file's last lines). */
function mappingUrlOf(tail: string): string | undefined {
  let at = tail.lastIndexOf('//# sourceMappingURL=');

  if (at < 0) at = tail.lastIndexOf('//@ sourceMappingURL=');

  if (at < 0) return undefined;

  const start = at + '//# sourceMappingURL='.length;
  let end = start;

  while (end < tail.length && tail[end] !== '\n' && tail[end] !== '\r' && tail[end] !== ' ') end++;

  return tail.slice(start, end) || undefined;
}

/** A `data:` URL's map (`data:application/json;base64,...` or percent-encoded). */
function dataUrlText(url: string): string | undefined {
  const comma = url.indexOf(',');

  if (comma < 0) return undefined;

  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);

  return meta.endsWith(';base64')
    ? Buffer.from(body, 'base64').toString('utf8')
    : decodeURIComponent(body);
}

/**
 * The source map of a generated file under `root`: its `sourceMappingURL` (a `data:` URL, a
 * relative path or a `file://` URL), else `<file>.map` beside it (`bun build
 * --sourcemap=external`). Undefined when it has none, or it can't be read or parsed.
 *
 * Bun applies a bundle's map itself to the stacks of modules it imports, but not to the
 * file it was started with (`bun dist/main.js`): frames there name the bundle, and are
 * resolved here.
 */
export function sourceMapOf(file: string, root: string): SourceMap | undefined {
  const key = `${root}\0${file}`;
  const cached = maps.get(key);

  if (cached !== undefined) return cached ?? undefined;

  let map: SourceMap | undefined;
  let chars = 0;

  try {
    const loaded = loadMap(file, root);

    map = loaded?.map;
    chars = loaded?.chars ?? 0;
  } catch {
    // A malformed URL or encoding: remembered as no map.
  }

  return maps.set(key, file, map ?? null, chars) ?? undefined;
}

function loadMap(file: string, root: string): { map: SourceMap; chars: number } | undefined {
  const source = readSourceLines(file, root);

  if (!source) return undefined;

  // The comment is on one of the last lines (an inline map's is as long as the map).
  const url = mappingUrlOf(source.slice(-5).join('\n'));
  const dir = dirname(file);
  let text: string | undefined;
  let mapDir = dir;

  if (url?.startsWith('data:')) text = dataUrlText(url);
  else {
    let mapPath: string;

    if (url === undefined) mapPath = `${file}.map`;
    else if (url.startsWith('file://')) mapPath = Bun.fileURLToPath(url);
    else if (/^[a-z][a-z0-9+.-]{0,30}:/i.test(url))
      return undefined; // http(s): not fetched
    else mapPath = resolve(dir, decodeURIComponent(url));

    text = readable(mapPath, root, /\.map$/) ? readText(mapPath) : undefined;
    mapDir = dirname(mapPath);
  }

  const map = text === undefined ? undefined : SourceMap.parse(text, mapDir);

  return map && { map, chars: text!.length };
}
