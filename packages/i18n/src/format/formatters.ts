import type { I18nFormats } from '../interfaces/module-options.interface';

const DATE_STYLES = new Set(['short', 'medium', 'long', 'full']);
/** Integers below this get their plural category and formatted count from a table. */
const SMALL = 1024;
/**
 * Locales with cached formatters at most: requested locales (`en-GB` formatting `en`'s
 * messages) come from clients, so past this the least recently used is dropped.
 */
const MAX_LOCALES = 128;

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/** Everything cached for one locale. */
class LocaleCache {
  readonly numbers = new Map<string, Intl.NumberFormat>();
  readonly dates = new Map<string, Intl.DateTimeFormat>();
  plural: Intl.PluralRules | undefined;
  ordinal: Intl.PluralRules | undefined;
  readonly categories: string[] = [];
  readonly ordinalCategories: string[] = [];
  readonly counts: string[] = [];
}

/**
 * The Intl formatters messages use, built once per locale and style and kept: building an
 * Intl.NumberFormat costs far more than using one. Locales must be canonical tags.
 */
export class Formatters {
  private readonly locales = new Map<string, LocaleCache>();

  constructor(private readonly formats: I18nFormats = {}) {}

  /** The locale used last: asking for it again skips the LRU bookkeeping. */
  private last: string | undefined;
  private lastCache: LocaleCache | undefined;

  /** The locale's caches, least recently used out past MAX_LOCALES. */
  private of(locale: string): LocaleCache {
    if (locale === this.last) return this.lastCache!;

    let cache = this.locales.get(locale);

    if (cache === undefined) {
      if (this.locales.size >= MAX_LOCALES) this.locales.delete(this.locales.keys().next().value!);

      cache = new LocaleCache();
    } else this.locales.delete(locale);

    // Re-inserted: Map keeps insertion order, so the first key is the least recently used.
    this.locales.set(locale, cache);
    this.last = locale;
    this.lastCache = cache;

    return cache;
  }

  /** @internal The locales with cached formatters, least recently used first (for tests). */
  get cachedLocales(): string[] {
    return [...this.locales.keys()];
  }

  number(locale: string, style: string | undefined): Intl.NumberFormat {
    const numbers = this.of(locale).numbers;
    const key = style ?? '';
    let format = numbers.get(key);

    if (!format)
      numbers.set(key, (format = new Intl.NumberFormat(locale, this.numberOptions(style))));

    return format;
  }

  date(locale: string, style: string | undefined, time: boolean): Intl.DateTimeFormat {
    const dates = this.of(locale).dates;
    const key = (time ? 't:' : 'd:') + (style ?? '');
    let format = dates.get(key);

    if (!format)
      dates.set(key, (format = new Intl.DateTimeFormat(locale, this.dateOptions(style, time))));

    return format;
  }

  /**
   * The plural category of `n` in `locale`. Small non-negative integers (most counts) are
   * answered from a table filled on first use: Intl.PluralRules.select() costs ~250ns.
   */
  category(locale: string, ordinal: boolean, n: number): string {
    const cache = this.of(locale);
    const rules = ordinal
      ? (cache.ordinal ??= new Intl.PluralRules(locale, { type: 'ordinal' }))
      : (cache.plural ??= new Intl.PluralRules(locale));

    if (!(n >= 0 && n < SMALL && Number.isInteger(n))) return rules.select(n);

    const table = ordinal ? cache.ordinalCategories : cache.categories;

    return (table[n] ??= rules.select(n));
  }

  /** `n` through the locale's default number format, small non-negative integers from a table. */
  count(locale: string, n: number): string {
    if (!(n >= 0 && n < SMALL && Number.isInteger(n)))
      return this.number(locale, undefined).format(n);

    const table = this.of(locale).counts;

    return (table[n] ??= this.number(locale, undefined).format(n));
  }

  /** Throws for a style no formatter knows (or a bad currency), so a typo fails at load. */
  check(kind: 'number' | 'date' | 'time', style: string): void {
    // Building one validates the options (Intl throws on a bad currency or option).
    const built =
      kind === 'number'
        ? new Intl.NumberFormat('en', this.numberOptions(style))
        : new Intl.DateTimeFormat('en', this.dateOptions(style, kind === 'time'));

    void built;
  }

  private numberOptions(style: string | undefined): Intl.NumberFormatOptions {
    if (style === undefined) return {};

    const custom = own(this.formats.number, style);

    if (custom) return custom;

    if (style === 'integer') return { maximumFractionDigits: 0 };

    if (style === 'percent') return { style: 'percent' };

    // `currency/EUR`, or the skeleton form `::currency/EUR`.
    const currency = /^(?:::)?currency\/([A-Za-z]{3})$/.exec(style);

    if (currency) {
      const code = currency[1]!.toUpperCase();

      if (!Intl.supportedValuesOf('currency').includes(code))
        throw new Error(`Unknown currency "${code}" in number style "${style}"`);

      return { style: 'currency', currency: code };
    }

    throw new Error(
      `Unknown number style "${style}": use integer, percent, currency/XXX or a name from formats.number`,
    );
  }

  private dateOptions(style: string | undefined, time: boolean): Intl.DateTimeFormatOptions {
    if (style === undefined) return time ? { timeStyle: 'short' } : { dateStyle: 'medium' };

    const custom = own(time ? this.formats.time : this.formats.date, style);

    if (custom) return custom;

    if (DATE_STYLES.has(style)) {
      const s = style as 'short' | 'medium' | 'long' | 'full';

      return time ? { timeStyle: s } : { dateStyle: s };
    }

    throw new Error(
      `Unknown ${time ? 'time' : 'date'} style "${style}": use short, medium, long, full or a name from formats.${time ? 'time' : 'date'}`,
    );
  }
}
