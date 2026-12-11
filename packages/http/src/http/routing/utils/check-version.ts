import type { VersionValue } from '../interfaces/versioning-options.interface';
import { VERSION_NEUTRAL } from '../routing.constants';

/** Unreserved URL characters (RFC 3986), so a version or prefix needs no encoding in a path. */
const URL_SAFE = /^[\w.~-]+$/;

/** URL-safe path text that isn't '.' or '..' (which URL parsers resolve away). */
export function isPathText(segment: string): boolean {
  return URL_SAFE.test(segment) && segment !== '.' && segment !== '..';
}

/**
 * A version value is VERSION_NEUTRAL or URL-safe text ('2', '1.1', 'beta'), alone or in a
 * non-empty list. Numbers are refused rather than coerced, everywhere a version is given.
 */
export function checkVersionValue(value: VersionValue, where: string): void {
  const list: unknown[] = Array.isArray(value) ? value : [value];

  if (list.length === 0) throw new Error(`${where}: the version list is empty`);

  for (const v of list) {
    if (v === VERSION_NEUTRAL) continue;

    if (typeof v !== 'string' || !isPathText(v)) {
      const shown = typeof v === 'string' ? `'${v}'` : String(v);
      const hint = typeof v === 'number' ? ` (write it as a string: '${v}')` : '';

      throw new Error(
        `${where}: version ${shown} must be VERSION_NEUTRAL or text of letters, digits, ` +
          `'.', '_', '-' or '~' (e.g. '2' or '1.1'; not '.' or '..')${hint}`,
      );
    }
  }
}

/** The versions a value names, without duplicates; VERSION_NEUTRAL is kept as is. */
export function versionList(value: VersionValue): Array<string | typeof VERSION_NEUTRAL> {
  return [...new Set(Array.isArray(value) ? value : [value as string | typeof VERSION_NEUTRAL])];
}
