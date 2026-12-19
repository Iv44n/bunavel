import { trimChar } from '@bunavel/core/internal';

/**
 * Validates a key and returns it the way Bun's S3 client will address it
 * (backslashes become `/`, leading and trailing slashes are dropped: Bun
 * before 1.5 stored `dir/` as `dir`, so objects it wrote stay readable by the
 * same key). Empty keys, `.`/`..`
 * segments and URL-like keys (`s3://`, `https://`, any `scheme://`) are
 * rejected: Bun would otherwise send `../x` outside the bucket path, or parse
 * `x://other/k` as a different bucket and key.
 */
export function normalizeKey(key: string): string {
  if (typeof key !== 'string') throw new TypeError('Storage: key must be a string');

  const normalized = trimChar(key.replaceAll('\\', '/'), '/');

  if (normalized === '') throw new TypeError('Storage: key must not be empty');

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(normalized))
    throw new TypeError(`Storage: invalid key "${key}" (pass a key, not a URL)`);

  if (normalized.split('/').some((part) => part === '.' || part === '..')) {
    throw new TypeError(`Storage: invalid key "${key}" ("." and ".." segments are not allowed)`);
  }

  return normalized;
}
