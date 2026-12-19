import { LOCAL_INTERNAL_DIR } from '../storage.constants';
import { normalizeKey } from './normalize-key';

/**
 * Validates a key for a disk on the file system and returns it normalized. On top of what
 * `normalizeKey()` refuses (empty keys, `.`/`..` segments, URLs), it refuses what could
 * address a file outside the disk's root, or a different file than on S3: a NUL byte, a
 * backslash (a separator on Windows), an absolute path (`/x`, `C:x`), empty segments (`a//b`
 * is the same file as `a/b`) and the disk's own internal directory. A trailing `/` is
 * dropped, as on every disk.
 */
export function localKey(key: string): string {
  if (typeof key !== 'string') throw new TypeError('LocalDisk: key must be a string');

  if (key.includes('\0')) throw new TypeError('LocalDisk: invalid key (it contains a NUL byte)');

  if (key.includes('\\'))
    throw new TypeError(`LocalDisk: invalid key "${key}" (backslashes are not allowed)`);

  if (key.startsWith('/') || /^[a-z]:/i.test(key))
    throw new TypeError(`LocalDisk: invalid key "${key}" (absolute paths are not allowed)`);

  const normalized = normalizeKey(key);

  if (normalized.includes('//'))
    throw new TypeError(`LocalDisk: invalid key "${key}" (empty segments are not allowed)`);

  // In any letter case: on a case-insensitive file system (APFS, NTFS) `.Bunavel` is the same directory.
  if (normalized.split('/', 1)[0]!.toLowerCase() === LOCAL_INTERNAL_DIR)
    throw new TypeError(`LocalDisk: invalid key "${key}" ("${LOCAL_INTERNAL_DIR}/" is reserved)`);

  return normalized;
}
