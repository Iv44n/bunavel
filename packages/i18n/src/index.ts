export { I18nModule } from './i18n.module';
export { I18nService } from './i18n.service';
export { I18N_OPTIONS } from './i18n.constants';
export { t, i18n, currentLanguage } from './i18n.functions';
export { runInLanguage } from './language-context';
export { UseLanguage } from './decorators/use-language.decorator';
export { FileLoader, type FileLoaderOptions } from './loaders/file.loader';
export { MemoryLoader } from './loaders/memory.loader';
export {
  AcceptLanguageResolver,
  CookieResolver,
  HeaderResolver,
  QueryResolver,
  UserResolver,
} from './resolvers/resolvers';
export { parseAcceptLanguage } from './utils/accept-language';
export { renderKeyTypes } from './utils/generate-types';
export { MessageSyntaxError } from './format/parse-message';
export type {
  I18nCallContext,
  I18nFormats,
  I18nLoader,
  I18nModuleAsyncOptions,
  I18nModuleOptions,
  I18nRegister,
  I18nValidationOptions,
  KeyPaths,
  LanguageResolver,
  LanguageResolverLike,
  ResolvedLanguages,
  TranslateOptions,
  TranslationKey,
  TranslationTree,
  Translations,
  Translator,
} from './interfaces';
