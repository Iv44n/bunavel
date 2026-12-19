import { KEY_TOKEN, MAX_LIST_KEYS, PREFIX_TOKEN } from '../storage.constants';
import type { StorageListInput } from '../storage.types';
import { listOptions } from './list-options';

/** Where one `list()` page starts, from its options and continuation token. */
export interface ListCursor {
  prefix: string;
  delimiter: string | undefined;
  /** 0 to 1000. */
  maxKeys: number;
  /** List keys after this one: `startAfter`, or the continuation token's key. */
  after: string | undefined;
  /**
   * Skip keys under this common prefix. `listPage()` updates it as it rolls keys up, so a
   * source that reads it while iterating can skip a whole subtree.
   */
  skipUnder: string | undefined;
}

/**
 * The cursor for `input`. A continuation token after a common prefix (`a/c/`) resumes past
 * everything under it; `startAfter` is a plain key comparison, as in S3. `owner` names the
 * disk in the error for a token it did not issue.
 */
export function listCursor(input: StorageListInput | undefined, owner: string): ListCursor {
  const {
    prefix = '',
    delimiter,
    startAfter,
    continuationToken,
    maxKeys: requested = MAX_LIST_KEYS,
  } = listOptions(input) ?? {};
  const maxKeys = Number.isFinite(requested)
    ? Math.max(0, Math.min(MAX_LIST_KEYS, Math.floor(requested)))
    : MAX_LIST_KEYS;
  let after = startAfter;
  let skipUnder: string | undefined;

  if (continuationToken !== undefined) {
    const isPrefix = continuationToken.startsWith(PREFIX_TOKEN);

    if (!isPrefix && !continuationToken.startsWith(KEY_TOKEN))
      throw new TypeError(`${owner}.list(): invalid continuationToken`);

    after = continuationToken.slice(PREFIX_TOKEN.length);

    if (isPrefix) skipUnder = after;
  }

  return { prefix, delimiter: delimiter || undefined, maxKeys, after, skipUnder };
}
