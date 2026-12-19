import type { S3ListObjectsResponse } from 'bun';
import { KEY_TOKEN, PREFIX_TOKEN } from '../storage.constants';
import type { ListCursor } from './list-cursor';

/** One object in a `list()` page. */
export type ListEntry = NonNullable<S3ListObjectsResponse['contents']>[number];

/**
 * One `list()` page in S3's response shape. `keys` yields, in UTF-8 byte order, the keys
 * under `cursor.prefix` that sort after `cursor.after`; it may read `cursor.skipUnder`
 * while iterating to skip a rolled-up subtree (keys under it are skipped here anyway).
 * `entry` describes each key that lands in `contents`.
 */
export async function listPage(
  name: string,
  cursor: ListCursor,
  keys: Iterable<string> | AsyncIterable<string>,
  entry: (key: string) => ListEntry | Promise<ListEntry>,
): Promise<S3ListObjectsResponse> {
  const { prefix, delimiter, maxKeys } = cursor;
  const found: string[] = [];
  const prefixes: string[] = [];
  let token: string | undefined;
  let isTruncated = false;

  for await (const key of keys) {
    if (cursor.skipUnder !== undefined && key.startsWith(cursor.skipUnder)) continue;

    if (found.length + prefixes.length >= maxKeys) {
      // With maxKeys 0 there is no last entry to resume from; report not truncated, so loops end.
      isTruncated = token !== undefined;
      break;
    }

    const cut = delimiter ? key.indexOf(delimiter, prefix.length) : -1;

    if (cut === -1) {
      found.push(key);
      token = KEY_TOKEN + key;
    } else {
      // Keys sharing a common prefix sort together, so later ones are skipped above.
      const common = key.slice(0, cut + delimiter!.length);

      prefixes.push(common);
      cursor.skipUnder = common;
      token = PREFIX_TOKEN + common;
    }
  }

  const contents = await Promise.all(found.map(entry));

  // Bun omits `contents` and an empty `prefix` from the response; so do we.
  return {
    name,
    ...(prefix !== '' && { prefix }),
    ...(delimiter && { delimiter }),
    maxKeys,
    keyCount: contents.length + prefixes.length,
    isTruncated,
    ...(isTruncated && { nextContinuationToken: token }),
    ...(contents.length > 0 && { contents }),
    ...(prefixes.length > 0 && { commonPrefixes: prefixes.map((p) => ({ prefix: p })) }),
  };
}
