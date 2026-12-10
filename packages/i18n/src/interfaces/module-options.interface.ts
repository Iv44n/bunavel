import type { ModuleImport, Token } from '@bunavel/core';
import type { I18nLoader, TranslationTree } from './loader.interface';
import type { LanguageResolverLike } from './resolver.interface';

/** Named Intl formats, used as `{price, number, money}` or `{at, date, day}`. */
export interface I18nFormats {
  number?: Record<string, Intl.NumberFormatOptions>;
  date?: Record<string, Intl.DateTimeFormatOptions>;
  time?: Record<string, Intl.DateTimeFormatOptions>;
}

export interface I18nValidationOptions {
  /**
   * Where issue codes are looked up: a zod `too_small` issue on a string tries
   * `validation.too_small_string`, then `validation.too_small`. Default `'validation'`.
   */
  keyPrefix?: string;
}

export interface I18nModuleOptions {
  /** The language used when nothing resolves one, and the last step of every fallback chain. */
  fallbackLanguage: string;
  /** Extra steps before `fallbackLanguage`, per language: `{ 'pt-BR': 'pt-PT' }`. */
  fallbacks?: Record<string, string | readonly string[]>;
  /** Where the catalogs come from: `new FileLoader({ path })` or your own. */
  loader?: I18nLoader;
  /** In-memory catalogs, by language (instead of a loader). */
  translations?: Readonly<Record<string, TranslationTree>>;
  /**
   * How a call's language is found, tried in order once per call (the first time something
   * asks): `new QueryResolver(['lang'])`, `new AcceptLanguageResolver()`, a function...
   */
  resolvers?: readonly LanguageResolverLike[];
  /** Writes a .d.ts declaring every key (at boot, and on each reload), so `t()` only accepts them. */
  typesOutputPath?: string;
  /** The module the generated .d.ts augments. Default `'bunavel/i18n'`. */
  typesModule?: string;
  /** Named number, date and time formats for messages. */
  formats?: I18nFormats;
  /**
   * Translates the messages of schema validation errors (HTTP, WebSocket, microservice,
   * GraphQL) in the call's language. Off by default.
   */
  validation?: boolean | I18nValidationOptions;
  /** What `t()` returns for a key no language in the chain has. Default: the key itself. */
  missingKey?: (key: string, lang: string) => string;
  /**
   * Warn (once per language and key) when a key is missing or answered by a fallback
   * language. Default: on unless `NODE_ENV=production`.
   */
  warnMissing?: boolean;
  /** Where warnings go. Default: the console. */
  logger?: { warn(message: string): void };
}

/** Options from other providers (a config service). */
export interface I18nModuleAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => I18nModuleOptions | Promise<I18nModuleOptions>;
}
