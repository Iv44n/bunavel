import { inject, Injectable, ModuleRef } from '@bunavel/core';
import { setAppValidationMessageFormatter } from '@bunavel/http/internal';
import { DEFAULT_VALIDATION_PREFIX, I18N_OPTIONS, I18N_RUNTIME } from './i18n.constants';
import type { I18nCallContext } from './interfaces/resolver.interface';
import type {
  TranslateOptions,
  TranslationKey,
  Translator,
} from './interfaces/translation-keys.interface';
import { runInLanguage } from './language-context';
import { activate, deactivate } from './utils/active-runtime';
import { issueTranslator } from './utils/translate-issue';

/**
 * Translations, in the current call's language without passing it along: inside an HTTP
 * request, a microservice message, a WebSocket message or a GraphQL request the language is
 * resolved once (the first time anything translates) and kept for the call; elsewhere it is
 * the one set with `run()`/`runInLanguage()`, else the fallback language.
 *
 *   class Orders {
 *     private readonly i18n = inject(I18nService);
 *     confirm(n: number) { return this.i18n.t('orders.confirmed', { args: { count: n } }); }
 *   }
 */
@Injectable()
export class I18nService {
  private readonly runtime = inject(I18N_RUNTIME);
  private readonly options = inject(I18N_OPTIONS);
  /** This app, as http and the free functions know it: its container. */
  private readonly app: object = inject(ModuleRef).container;
  private removeValidation: (() => void) | undefined;

  /** `key`'s message in the current language (or `options.lang`), its placeholders filled. */
  t(key: TranslationKey, options?: TranslateOptions): string {
    return this.runtime.t(key, options);
  }

  /** Whether `key` exists in the current language's chain (or `lang`'s). */
  has(key: string, lang?: string): boolean {
    return this.runtime.has(key, lang);
  }

  /** The current language: the catalog that answers (see the class comment). */
  get language(): string {
    return this.runtime.current().lang;
  }

  /** The locale numbers and dates are formatted in: the one asked for (`en-GB` when `en` answers). */
  get locale(): string {
    return this.runtime.current().locale;
  }

  /** The languages with a catalog, as canonical tags. */
  get languages(): readonly string[] {
    return this.runtime.languages;
  }

  get fallbackLanguage(): string {
    return this.runtime.fallbackLanguage;
  }

  /** Every key of every language, sorted. */
  keys(): string[] {
    return this.runtime.keys();
  }

  /**
   * Sets the current call's language (or `ctx`'s) for the rest of the call: after loading a
   * profile, say. Matched against the catalogs like a resolved one.
   */
  setLanguage(lang: string, ctx?: I18nCallContext): void {
    this.runtime.setLanguage(lang, ctx);
  }

  /** The language of the call `ctx`, resolved now if it wasn't yet. */
  languageOf(ctx: I18nCallContext): string {
    return this.runtime.languageOf(ctx).lang;
  }

  /** Runs `fn` with `lang` as the current language (a job, a mail for another user). */
  run<R>(lang: string, fn: () => R): R {
    return runInLanguage(lang, fn);
  }

  /** `t()` bound to `lang` (default: the current language): for templates and jobs. */
  translator(lang?: string): Translator {
    return this.runtime.translator(lang);
  }

  /** Reloads the catalogs (and the key types); on failure the old ones stay and it throws. */
  reload(): Promise<void> {
    return this.runtime.reload();
  }

  onModuleInit(): void {
    activate(this.app, this.runtime);
    const validation = this.options.validation;

    if (validation) {
      const prefix =
        (typeof validation === 'object' ? validation.keyPrefix : undefined) ??
        DEFAULT_VALIDATION_PREFIX;

      this.removeValidation = setAppValidationMessageFormatter(
        this.app,
        issueTranslator(this.runtime, prefix),
      );
    }
  }

  /** The watch starts once the app booted, so a failed boot leaves nothing running. */
  onApplicationBootstrap(): void {
    this.runtime.watch();
  }

  onModuleDestroy(): void {
    this.removeValidation?.();
    this.removeValidation = undefined;
    deactivate(this.app, this.runtime);
    this.runtime.close();
  }
}
