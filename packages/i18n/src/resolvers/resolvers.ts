import type {
  I18nCallContext,
  LanguageResolver,
  ResolvedLanguages,
} from '../interfaces/resolver.interface';
import { parseAcceptLanguage } from '../utils/accept-language';
import { readCookie, readHeader, readQuery, readUser } from './read-call';

const MAX_CACHED_HEADER = 256;
const MAX_CACHED_HEADERS = 256;

const list = (names: string | readonly string[]): readonly string[] =>
  typeof names === 'string' ? [names] : names;

/** `?lang=fr`: the first of `names` the query has. Default `['lang']`. */
export class QueryResolver implements LanguageResolver {
  private readonly names: readonly string[];

  constructor(names: string | readonly string[] = ['lang']) {
    this.names = list(names);
  }

  resolve(ctx: I18nCallContext): ResolvedLanguages {
    for (const name of this.names) {
      const value = readQuery(ctx, name);

      if (value) return value;
    }

    return undefined;
  }
}

/**
 * Accept-Language, by q-value: `fr-CH, fr;q=0.9, en;q=0.8` tries `fr-CH`, then `fr`, then `en`,
 * each matched with its region dropped when needed (`en-GB` answers `en`).
 */
export class AcceptLanguageResolver implements LanguageResolver {
  // Browsers send a handful of distinct headers: each is parsed once (bounded, as clients
  // choose them).
  private readonly parsed = new Map<string, readonly string[]>();

  resolve(ctx: I18nCallContext): ResolvedLanguages {
    const header = readHeader(ctx, 'accept-language');

    if (!header) return undefined;

    // A long header is parsed every time rather than cached: it can't flush the cache.
    if (header.length > MAX_CACHED_HEADER) return parseAcceptLanguage(header);

    let langs = this.parsed.get(header);

    if (langs === undefined) {
      if (this.parsed.size >= MAX_CACHED_HEADERS) this.parsed.clear();

      langs = parseAcceptLanguage(header);
      this.parsed.set(header, langs);
    }

    return langs;
  }
}

/** A header holding one language (`x-lang: fr`): the first of `names` present. */
export class HeaderResolver implements LanguageResolver {
  private readonly names: readonly string[];

  constructor(names: string | readonly string[] = ['x-lang']) {
    this.names = list(names);
  }

  resolve(ctx: I18nCallContext): ResolvedLanguages {
    for (const name of this.names) {
      const value = readHeader(ctx, name)?.trim();

      if (value) return value;
    }

    return undefined;
  }
}

/** A cookie holding the language: the first of `names` present. Default `['lang']`. */
export class CookieResolver implements LanguageResolver {
  private readonly names: readonly string[];

  constructor(names: string | readonly string[] = ['lang']) {
    this.names = list(names);
  }

  resolve(ctx: I18nCallContext): ResolvedLanguages {
    for (const name of this.names) {
      const value = readCookie(ctx, name);

      if (value) return value;
    }

    return undefined;
  }
}

/**
 * The authenticated user's preference: a property of `ctx.user` (default `'locale'`, then
 * `'language'`, `'lang'`), or a function of the user. Runs when something first translates,
 * so put it after the guards: a `t()` in a guard before authentication resolves without it.
 */
export class UserResolver implements LanguageResolver {
  constructor(
    private readonly pick: string | readonly string[] | ((user: never) => ResolvedLanguages) = [
      'locale',
      'language',
      'lang',
    ],
  ) {}

  resolve(ctx: I18nCallContext): ResolvedLanguages {
    const user = readUser(ctx);

    if (typeof user !== 'object' || user === null) return undefined;

    const pick = this.pick;

    if (typeof pick === 'function') return (pick as (u: unknown) => ResolvedLanguages)(user);

    for (const name of list(pick)) {
      const value = (user as Record<string, unknown>)[name];

      if (typeof value === 'string' && value) return value;
    }

    return undefined;
  }
}
