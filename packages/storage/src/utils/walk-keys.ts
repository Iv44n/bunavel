import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { byUtf8 } from './by-utf8';
import { isMissingPath } from './is-missing-path';
import type { ListCursor } from './list-cursor';

/**
 * The keys of the regular files under `dir`, in UTF-8 byte order of the whole key, for one
 * `list()` page: only those under `cursor.prefix` and after `cursor.after`. Directories that
 * hold none of them are not read, nor are subtrees under `cursor.skipUnder` (read lazily, as
 * `listPage()` rolls keys up). Symlinks are not followed or listed, so a listing never leaves
 * the root. `keep(key)` drops names that are not valid keys, and the internal directory.
 */
export async function* walkKeys(
  dir: string,
  cursor: ListCursor,
  keep: (key: string) => boolean,
  base = '',
): AsyncGenerator<string> {
  let entries: Dirent[];

  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    // Removed while listing (or never there): no keys.
    if (isMissingPath(error)) return;

    throw error;
  }

  // A directory sorts as `name/`: every key under it starts so, which puts `a-b` before
  // `a/x` as in a flat key space.
  const sorted = entries
    .filter((e) => e.isFile() || e.isDirectory())
    .map((e) => ({ entry: e, key: base + e.name + (e.isDirectory() ? '/' : '') }))
    .sort((a, b) => byUtf8(a.key, b.key));

  for (const { entry, key } of sorted) {
    if (!keep(entry.isDirectory() ? key.slice(0, -1) : key)) continue;

    if (entry.isDirectory()) {
      if (enters(key, cursor)) yield* walkKeys(join(dir, entry.name), cursor, keep, key);
    } else if (
      key.startsWith(cursor.prefix) &&
      (cursor.after === undefined || byUtf8(key, cursor.after) > 0) &&
      !(cursor.skipUnder !== undefined && key.startsWith(cursor.skipUnder))
    ) {
      yield key;
    }
  }
}

/** Whether a directory (as `a/b/`) may hold keys for this page. */
function enters(dir: string, cursor: ListCursor): boolean {
  const { prefix, after, skipUnder } = cursor;

  if (!dir.startsWith(prefix) && !prefix.startsWith(dir)) return false;

  if (skipUnder !== undefined && dir.startsWith(skipUnder)) return false;

  // Every key under `dir` starts with it; when `dir` sorts before `after` and `after` is not
  // under it, they differ inside `dir`, so every such key sorts before `after` too.
  return after === undefined || byUtf8(dir, after) > 0 || after.startsWith(dir);
}
