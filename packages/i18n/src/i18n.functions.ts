import type { I18nCallContext } from './interfaces/resolver.interface';
import type {
  TranslateOptions,
  TranslationKey,
  Translator,
} from './interfaces/translation-keys.interface';
import { runtimeFor } from './utils/active-runtime';

/**
 * `I18nService.t()` without injecting it (in a mail template, a plain function): the current
 * language, with the catalogs of the current call's app (outside a call, of the newest app
 * that registered I18nModule).
 */
export function t(key: TranslationKey, options?: TranslateOptions): string {
  return runtimeFor().t(key, options);
}

/** The current language (see I18nService.language). */
export function currentLanguage(): string {
  return runtimeFor().current().lang;
}

/**
 * The translator of a call's context, in a handler, guard or filter:
 *
 *   @Get('/') hello(ctx: Ctx<'/'>) { return i18n(ctx).t('greeting', { args: { name: 'Ada' } }); }
 */
export function i18n(ctx: I18nCallContext): Translator {
  const runtime = runtimeFor(ctx);

  return runtime.translator(runtime.languageOf(ctx));
}
