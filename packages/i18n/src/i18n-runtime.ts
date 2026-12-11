import { currentCall } from '@bunavel/core';
import { Catalog } from './catalog';
import { formatMessage } from './format/format-message';
import { Formatters } from './format/formatters';
import { DEFAULT_TYPES_MODULE } from './i18n.constants';
import type { I18nLoader } from './interfaces/loader.interface';
import type { I18nModuleOptions } from './interfaces/module-options.interface';
import type { I18nCallContext, LanguageResolverLike } from './interfaces/resolver.interface';
import type { TranslateOptions, Translator } from './interfaces/translation-keys.interface';
import { forcedLanguage } from './language-context';
import { MemoryLoader } from './loaders/memory.loader';
import { callKey } from './utils/call-key';
import { writeKeyTypes } from './utils/generate-types';
import type { MatchedLanguage } from './utils/language-matcher';

/** Warnings kept at most (one per language and key): a flood of bad keys can't grow it forever. */
const MAX_WARNED = 10_000;

/**
 * What I18nService runs on: the compiled catalogs (swapped whole on reload), the resolvers,
 * and each call's language, resolved the first time the call translates and kept for it.
 * @internal
 */
export class I18nRuntime {
  private catalog!: Catalog;
  private fallbackMatch!: MatchedLanguage;
  private readonly formatters: Formatters;
  private readonly loader: I18nLoader;
  private readonly resolvers: readonly LanguageResolverLike[];
  /** Each call's language, by the call's key (see callKey): dropped with it. */
  private readonly perCall = new WeakMap<object, MatchedLanguage>();
  private readonly warned = new Set<string>();
  private readonly warn: ((message: string) => void) | undefined;
  private readonly log: (message: string) => void;
  private stopWatching: (() => void) | undefined;
  private reloading: Promise<void> | undefined;

  private constructor(private readonly options: I18nModuleOptions) {
    if (!options.fallbackLanguage) throw new Error('I18nModule: fallbackLanguage is required');

    if (options.loader && options.translations)
      throw new Error('I18nModule: pass either loader or translations, not both');

    this.loader = options.loader ?? new MemoryLoader(options.translations ?? {});
    this.formatters = new Formatters(options.formats);
    this.resolvers = options.resolvers ?? [];
    const logger = options.logger ?? console;

    this.log = (message) => logger.warn(message);
    const warnMissing = options.warnMissing ?? process.env.NODE_ENV !== 'production';

    this.warn = warnMissing ? this.log : undefined;
  }

  /** Loads and compiles the catalogs, and writes the key types. */
  static async create(options: I18nModuleOptions): Promise<I18nRuntime> {
    const runtime = new I18nRuntime(options);

    await runtime.load();

    return runtime;
  }

  /** Starts watching the catalogs (once the app booted). */
  watch(): void {
    if (this.stopWatching || !this.loader.watch) return;

    this.stopWatching = this.loader.watch(
      () => void this.reloadLogged(),
      (error) => this.log(`i18n: watching the catalogs failed, restarting: ${error.message}`),
    );
  }

  /** Reloads the catalogs; on failure the old ones stay and the error is thrown. */
  reload(): Promise<void> {
    // One at a time: a reload asked for while one runs waits for it, then runs.
    const run = (this.reloading ?? Promise.resolve()).then(() => this.load());
    const settled = run.catch(() => {});

    this.reloading = settled;
    void settled.then(() => {
      if (this.reloading === settled) this.reloading = undefined;
    });

    return run;
  }

  close(): void {
    this.stopWatching?.();
    this.stopWatching = undefined;
  }

  get languages(): readonly string[] {
    return this.catalog.languages;
  }

  get fallbackLanguage(): string {
    return this.catalog.fallback;
  }

  keys(): string[] {
    return this.catalog.keys();
  }

  /**
   * The language `t()` uses now: one set with runInLanguage(), else the current call's
   * (resolved once per call), else the fallback language.
   */
  current(): MatchedLanguage {
    const forced = forcedLanguage();

    if (forced !== undefined) return this.match(forced);

    const call = currentCall();

    return call === undefined ? this.fallbackMatch : this.ofKey(callKey(call));
  }

  /** The language of the call `ctx`, resolved (and kept) if it wasn't yet. */
  languageOf(ctx: I18nCallContext): MatchedLanguage {
    return this.ofKey(callKey(ctx));
  }

  /** Sets the language of the call `ctx` (default: the current one), for the rest of it. */
  setLanguage(lang: string, ctx?: I18nCallContext): void {
    const call = ctx ?? currentCall();

    if (call === undefined)
      throw new Error('setLanguage(): not inside a call; use runInLanguage() instead');

    this.perCall.set(callKey(call), this.match(lang));
  }

  /** The catalog language (and locale) for `lang`, else the fallback language. */
  match(lang: string): MatchedLanguage {
    return this.catalog.matcher.match(lang) ?? this.fallbackMatch;
  }

  t(key: string, options?: TranslateOptions): string {
    const lang = options?.lang === undefined ? this.current() : this.match(options.lang);

    return this.translate(key, lang, options);
  }

  /** `key` in `lang`, through its fallback chain. */
  translate(key: string, lang: MatchedLanguage, options?: Omit<TranslateOptions, 'lang'>): string {
    const catalog = this.catalog;
    const chain = catalog.chain(lang.lang);

    for (let i = 0; i < chain.length; i++) {
      const from = chain[i]!;
      const message = catalog.messages.get(from)?.get(key);

      if (message === undefined) continue;

      if (i > 0 && this.warn) this.warnOnce(lang.lang, key, `answered from "${from}"`);

      return typeof message === 'string'
        ? message
        : formatMessage(message, options?.args, lang.locale, from, this.formatters, this.onBad);
    }

    if (options?.defaultValue !== undefined) return options.defaultValue;

    if (this.warn) this.warnOnce(lang.lang, key, 'missing in every fallback language');

    return this.options.missingKey ? this.options.missingKey(key, lang.lang) : key;
  }

  /** Whether `key` exists in `lang`'s chain (default: the current language's). */
  has(key: string, lang?: string | MatchedLanguage): boolean {
    const catalog = this.catalog;
    const matched =
      lang === undefined ? this.current() : typeof lang === 'string' ? this.match(lang) : lang;

    return catalog.chain(matched.lang).some((l) => catalog.messages.get(l)?.has(key) === true);
  }

  translator(lang?: string | MatchedLanguage): Translator {
    const bound =
      lang === undefined ? this.current() : typeof lang === 'string' ? this.match(lang) : lang;

    return {
      lang: bound.lang,
      locale: bound.locale,
      t: (key, options) => this.translate(key, bound, options),
      has: (key) => this.has(key, bound),
    };
  }

  private readonly onBad = (name: string, value: unknown, error: unknown): void => {
    this.warn?.(
      `i18n: argument "${name}" (${String(value)}) can't be formatted: ${(error as Error).message}`,
    );
  };

  private ofKey(key: object): MatchedLanguage {
    const known = this.perCall.get(key);

    if (known !== undefined) return known;

    const lang = this.resolve(key);

    this.perCall.set(key, lang);

    return lang;
  }

  private resolve(ctx: object): MatchedLanguage {
    const matcher = this.catalog.matcher;

    for (const resolver of this.resolvers) {
      const found = typeof resolver === 'function' ? resolver(ctx) : resolver.resolve(ctx);

      if (!found) continue;

      for (const candidate of typeof found === 'string' ? [found] : found) {
        const lang = matcher.match(candidate);

        if (lang !== undefined) return lang;
      }
    }

    return this.fallbackMatch;
  }

  private async load(): Promise<void> {
    const options = this.options;
    const translations = await this.loader.load();
    const catalog = Catalog.build(
      translations,
      options.fallbackLanguage,
      options.fallbacks ?? {},
      this.formatters,
      this.log,
    );
    const fallback = catalog.matcher.match(options.fallbackLanguage);

    if (catalog.languages.length > 0 && fallback === undefined)
      throw new Error(
        `I18nModule: no catalog for the fallback language "${options.fallbackLanguage}" (have: ${catalog.languages.join(', ')})`,
      );

    this.catalog = catalog;
    this.fallbackMatch = { lang: catalog.fallback, locale: catalog.fallback };
    this.warned.clear();
    // After the swap, and never fatal: a types file that can't be written doesn't cost the catalogs.
    await this.writeTypes(catalog);
  }

  private async writeTypes(catalog: Catalog): Promise<void> {
    const path = this.options.typesOutputPath;

    if (!path || process.env.NODE_ENV === 'production') return;

    try {
      await writeKeyTypes(
        path,
        catalog.keys(),
        this.options.typesModule ?? DEFAULT_TYPES_MODULE,
        this.loader.root,
      );
    } catch (error) {
      this.log(`i18n: cannot write the key types to ${path}: ${(error as Error).message}`);
    }
  }

  private async reloadLogged(): Promise<void> {
    try {
      await this.reload();
    } catch (error) {
      this.log(`i18n: reload failed, keeping the previous catalogs: ${(error as Error).message}`);
    }
  }

  private warnOnce(lang: string, key: string, what: string): void {
    const id = `${lang}\u0000${key}`;

    if (this.warned.has(id) || this.warned.size >= MAX_WARNED) return;

    this.warned.add(id);
    this.warn!(`i18n: "${key}" for "${lang}" ${what}`);
  }
}
