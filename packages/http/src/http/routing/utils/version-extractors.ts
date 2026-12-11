import type { VersioningOptions } from '../interfaces/versioning-options.interface';
import { DEFAULT_MEDIA_TYPE_KEY } from '../routing.constants';
import { checkVersionValue } from './check-version';

/** A custom extractor threw or returned something that isn't a version. */
export class VersionExtractionError {
  constructor(readonly error: unknown) {}
}

/**
 * Reads the version a request asks for: undefined when it names none, a
 * VersionExtractionError when a custom extractor failed.
 */
export type VersionExtractor = (
  req: Request,
) => string | readonly string[] | undefined | VersionExtractionError;

/** The extractor for a header, media-type or custom versioning setup (URI needs none). */
export function versionExtractor(options: VersioningOptions): VersionExtractor | undefined {
  switch (options.type) {
    case 'uri':
      return undefined;

    case 'header': {
      const name = options.header.toLowerCase();

      return (req) => {
        const value = req.headers.get(name);

        return value === null || value === '' ? undefined : value.trim();
      };
    }

    case 'media-type': {
      const key = (options.key ?? DEFAULT_MEDIA_TYPE_KEY).toLowerCase();

      return (req) => {
        const accept = req.headers.get('accept');

        return accept === null ? undefined : mediaTypeVersion(accept, key);
      };
    }

    case 'custom': {
      const extract = options.extractor;

      return (req) => {
        try {
          return toVersions(extract(req));
        } catch (error) {
          return new VersionExtractionError(error);
        }
      };
    }
  }
}

/**
 * A custom extractor's result as versions: text (numbers become text), a list of them, or
 * undefined for none ('', null, an empty list). Anything else is the extractor's bug.
 */
function toVersions(out: unknown): string | readonly string[] | undefined {
  if (typeof out === 'string') return out === '' ? undefined : out;

  if (out === undefined || out === null) return undefined;

  if (typeof out === 'number') return String(out);

  if (Array.isArray(out)) {
    if (out.length === 0) return undefined;

    return out.map((v: unknown) => {
      if (typeof v === 'string') return v;

      if (typeof v === 'number') return String(v);

      throw new TypeError(`the version extractor returned a list holding ${describe(v)}`);
    });
  }

  throw new TypeError(
    `the version extractor returned ${describe(out)}; return a version, a list of versions or undefined`,
  );
}

const describe = (v: unknown) =>
  v === null
    ? 'null'
    : Array.isArray(v)
      ? 'an array'
      : `${/^[aeiou]/.test(typeof v) ? 'an' : 'a'} ${typeof v}`;

/**
 * The value of the `key` parameter in an Accept header ('application/json;v=2' → '2'). The
 * key must start a parameter (after ';' and optional spaces), so 'v=' never matches 'lev=1'.
 */
export function mediaTypeVersion(accept: string, key: string): string | undefined {
  const lower = accept.toLowerCase();

  for (let at = lower.indexOf(key); at !== -1; at = lower.indexOf(key, at + 1)) {
    let before = at - 1;

    while (before >= 0 && (lower[before] === ' ' || lower[before] === '\t')) before--;

    if (before < 0 || lower[before] !== ';') continue;

    const start = at + key.length;
    let end = start;

    while (end < accept.length && !';, \t'.includes(accept[end]!)) end++;

    if (end > start) return accept.slice(start, end).replace(/^"(.*)"$/, '$1');
  }

  return undefined;
}

/** Checks a versioning setup when enableVersioning() is called. */
export function checkVersioningOptions(options: VersioningOptions): void {
  // Read loosely: the options may come from untyped config.
  const o = (options ?? {}) as unknown as Record<string, unknown>;
  const type = o.type;

  if (type === 'header') {
    if (typeof o.header !== 'string' || !/^[!#$%&'*+.^_`|~\w-]+$/.test(o.header))
      throw new Error(
        "enableVersioning({ type: 'header' }): header must be a header name, e.g. 'X-API-Version'",
      );
  } else if (type === 'media-type') {
    if (o.key !== undefined && (typeof o.key !== 'string' || o.key === ''))
      throw new Error("enableVersioning({ type: 'media-type' }): key must be text such as 'v='");
  } else if (type === 'custom') {
    if (typeof o.extractor !== 'function')
      throw new Error("enableVersioning({ type: 'custom' }): extractor must be a function");
  } else if (type === 'uri') {
    if (o.prefix !== undefined && o.prefix !== false && !/^[\w.~-]*$/.test(String(o.prefix)))
      throw new Error(
        "enableVersioning({ type: 'uri' }): prefix must be URL-safe text such as 'v', or false",
      );
  } else {
    throw new Error(
      `enableVersioning(): type must be 'uri', 'header', 'media-type' or 'custom' (got ${String(type)})`,
    );
  }

  if (o.defaultVersion !== undefined)
    checkVersionValue(o.defaultVersion as never, 'enableVersioning({ defaultVersion })');
}
