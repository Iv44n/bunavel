import type { HttpMethod } from '../../interfaces/http-method.interface';
import { isPathText } from './check-version';
import {
  isWildcard,
  methodMatches,
  patternMatches,
  segments,
} from '../../middleware/route-matching';
import type {
  GlobalPrefixExclude,
  GlobalPrefixOptions,
} from '../interfaces/global-prefix-options.interface';

/** The prefix and its excludes, checked and normalized once, when setGlobalPrefix() is called. */
export interface GlobalPrefix {
  /** '/api' (no trailing slash). */
  readonly path: string;
  readonly exclude: readonly GlobalPrefixExclude[];
}

/** undefined for '' or '/': no prefix. */
export function toGlobalPrefix(
  prefix: string,
  options: GlobalPrefixOptions = {},
): GlobalPrefix | undefined {
  if (typeof prefix !== 'string') throw new Error('setGlobalPrefix(): the prefix must be a string');

  const segs = segments(prefix);

  if (segs.some((s) => !isPathText(s))) {
    throw new Error(
      `setGlobalPrefix('${prefix}'): use a literal path of URL-safe text such as 'api' or 'api/v1' (letters, digits, '.', '_', '-', '~'; no params, wildcards, spaces, '?', '#', '%', '//', '.' or '..')`,
    );
  }

  const exclude = options.exclude ?? [];

  for (const e of exclude) {
    const path = typeof e === 'string' ? e : e?.path;

    if (typeof path !== 'string')
      throw new Error('setGlobalPrefix(): exclude takes path patterns or { path, method }');

    const parts = segments(path);

    if (
      parts.some(
        (s, i) => (s.includes('*') && !isWildcard(s)) || (isWildcard(s) && i !== parts.length - 1),
      )
    )
      throw new Error(
        `setGlobalPrefix(): exclude '${path}': a wildcard must be the whole final segment ('webhooks/*')`,
      );
  }

  return segs.length === 0 ? undefined : { path: `/${segs.join('/')}`, exclude };
}

/** Whether a route (its path without prefix or version, and method) is left out of the prefix. */
export function isExcluded(prefix: GlobalPrefix, path: string, method: HttpMethod): boolean {
  return prefix.exclude.some(
    (e) => methodMatches(e, method) && patternMatches(typeof e === 'string' ? e : e.path, path),
  );
}
