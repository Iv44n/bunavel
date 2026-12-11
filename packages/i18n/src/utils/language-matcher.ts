/** Matches kept at most: candidates come from clients, so the cache can't grow without bound. */
const MAX_CACHED = 512;

/**
 * A language tag in the form Intl accepts (`en_US` becomes `en-US`, case normalized), or
 * undefined when it isn't a valid BCP 47 tag.
 */
export function canonicalTag(tag: string): string | undefined {
  const trimmed = tag.trim().replace(/_/g, '-');

  if (!trimmed || trimmed.length > 64) return undefined;

  try {
    return Intl.getCanonicalLocales(trimmed)[0];
  } catch {
    return undefined;
  }
}

/**
 * The language, script and region of a canonical tag (`en-GB` of `en-GB-oxendict-u-nu-arab-x-a`):
 * what formatting uses. Variants and extensions are dropped, so a client can't change digits
 * (`-u-nu-`) or the calendar (`-u-ca-`), nor make every request a new formatter (`-x-...`).
 */
export function formattingLocale(tag: string): string {
  try {
    const { language, script, region } = new Intl.Locale(tag);

    return [language, script, region].filter(Boolean).join('-');
  } catch {
    return tag;
  }
}

/** `a-b-c`, `a-b`, `a`: the tag and each shorter prefix, longest first. */
export function truncations(tag: string): string[] {
  const parts = tag.split('-');
  const out: string[] = [];

  for (let n = parts.length; n > 0; n--) {
    // A lone single-letter subtag (`-x`, `-u`) starts an extension: drop it with what follows.
    if (n < parts.length && parts[n - 1]!.length === 1) continue;

    out.push(parts.slice(0, n).join('-'));
  }

  return out;
}

/** The tag with its likely script and region added (`zh-TW` is `zh-Hant-TW`), lower-cased. */
function maximize(tag: string): Intl.Locale | undefined {
  try {
    const locale = new Intl.Locale(tag);

    // `und` (undetermined) maximizes to `en-Latn-US`: it names no language.
    return locale.language === 'und' ? undefined : locale.maximize();
  } catch {
    return undefined;
  }
}

/** language-script-region of a maximized locale, lower-cased (extensions dropped). */
const maxKey = (max: Intl.Locale): string =>
  [max.language, max.script, max.region].filter(Boolean).join('-').toLowerCase();

/** The script `tag` is likely written in (`Hant` for `zh-TW`), if known. */
function likelyScript(tag: string): string | undefined {
  return maximize(tag)?.script;
}

/**
 * `tag` without a script subtag that is already its likely one (`en-Latn-GB` is `en-GB`), so
 * a catalog named without the script matches it exactly.
 */
function dropLikelyScript(tag: string): string {
  try {
    const locale = new Intl.Locale(tag);

    if (!locale.script) return tag;

    const parts = tag.split('-');
    const without = [parts[0], ...parts.slice(2)].join('-');

    return likelyScript(without) === locale.script ? without : tag;
  } catch {
    return tag;
  }
}

const scriptKey = (max: Intl.Locale): string | undefined =>
  max.script ? `${max.language}-${max.script}`.toLowerCase() : undefined;

/** A requested language matched to a catalog: `lang` has the messages, `locale` formats them. */
export interface MatchedLanguage {
  readonly lang: string;
  /** The tag asked for, reduced to language-script-region (`en-GB` when `en` answers), for Intl. */
  readonly locale: string;
}

/**
 * Maps a requested language to one the catalogs have. Tags are canonicalized (`en_us` is
 * `en-US`), then an exact catalog wins: the tag, its shorter forms (`en-GB-oxendict`,
 * `en-GB`), the same with its likely script (`zh-HK` reaches `zh-Hant`), the bare language.
 * Only then likely forms: a catalog that maximizes the same (`zh-Hant-TW` reaches `zh-TW`),
 * one with the same language and script (`zh-HK` reaches `zh-TW`, both Hant), and finally a
 * regional variant of the language (`pt` reaches `pt-BR`). Results are cached.
 */
export class LanguageMatcher {
  private readonly exact = new Map<string, string>();
  private readonly byMaximized = new Map<string, string>();
  private readonly byScript = new Map<string, string>();
  private readonly byBase = new Map<string, string>();
  private readonly cache = new Map<string, MatchedLanguage | null>();

  /** `languages` must be canonical tags (see canonicalTag). */
  constructor(readonly languages: readonly string[]) {
    for (const lang of languages) this.exact.set(lang.toLowerCase(), lang);

    for (const lang of languages) {
      const lower = lang.toLowerCase();
      const max = maximize(lang);

      if (max) {
        const full = maxKey(max);

        // A catalog that is already its maximized form, or its language-script, wins.
        if (!this.byMaximized.has(full) || this.exact.get(full) === lang)
          this.byMaximized.set(full, lang);

        const script = scriptKey(max);

        if (script && (!this.byScript.has(script) || script === lower))
          this.byScript.set(script, lang);
      }

      const base = lower.split('-')[0]!;

      // A language that is its own base wins over its regional variants.
      if (base === lower || !this.byBase.has(base)) this.byBase.set(base, lang);
    }
  }

  /** The catalog language for `candidate` (and the locale to format in), or undefined. */
  match(candidate: string): MatchedLanguage | undefined {
    const hit = this.cache.get(candidate);

    if (hit !== undefined) return hit ?? undefined;

    const canonical = canonicalTag(candidate);
    const lang = canonical === undefined ? undefined : this.find(canonical);
    const found = lang === undefined ? undefined : { lang, locale: formattingLocale(canonical!) };

    if (this.cache.size >= MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);

    this.cache.set(candidate, found ?? null);

    return found;
  }

  /**
   * The catalog languages `lang` falls back through before the fallback language: its shorter
   * forms and its likely language-script (`zh-TW` to `zh-Hant`, then `zh`), never a longer
   * tag (`en` doesn't fall back to `en-Latn`).
   */
  parentsOf(lang: string): string[] {
    const script = likelyScript(lang);
    const out: string[] = [];

    for (const tag of this.walk(dropLikelyScript(lang))) {
      const found = this.exact.get(tag.toLowerCase());

      if (found === undefined || found === lang || out.includes(found)) continue;

      // Another script isn't a fallback: `sr-Latn` doesn't fall back to (Cyrillic) `sr`.
      if (script !== undefined && likelyScript(found) !== script) continue;

      out.push(found);
    }

    return out;
  }

  private find(requested: string): string | undefined {
    // A catalog named exactly as asked always wins.
    const direct = this.exact.get(requested.toLowerCase());

    if (direct !== undefined) return direct;

    const locale = dropLikelyScript(requested);
    const max = maximize(locale);
    const script = max === undefined ? undefined : scriptKey(max);

    for (const tag of this.walk(locale)) {
      const found = this.exact.get(tag.toLowerCase());

      if (found === undefined) continue;

      // A catalog in another script (`zh` is Hans) loses to one in the request's (`zh-TW` for
      // `zh-HK`, both Hant).
      if (max !== undefined && script !== undefined && likelyScript(found) !== max.script) {
        const sameScript = this.byScript.get(script);

        if (sameScript !== undefined) return sameScript;
      }

      return found;
    }

    if (max === undefined) return undefined;

    return (
      this.byMaximized.get(maxKey(max)) ??
      (script === undefined ? undefined : this.byScript.get(script)) ??
      this.byBase.get(max.language.toLowerCase())
    );
  }

  /** The tag's shorter forms, then its maximized form's, then the bare language. */
  private *walk(locale: string): Generator<string> {
    const own = truncations(locale);
    const bare = own.at(-1)!;

    for (const tag of own) if (tag !== bare) yield tag;

    // Likely forms no longer than the tag itself: `zh-HK` reaches `zh-Hant`, but `en` never
    // reaches `en-Latn` (a more specific catalog isn't a match for the bare language).
    const depth = own[0]!.split('-').length;
    const max = maximize(locale)?.toString();

    if (max && max !== locale)
      for (const tag of truncations(max))
        if (tag !== bare && tag.split('-').length <= depth) yield tag;

    if (bare !== 'und') yield bare;
  }
}
