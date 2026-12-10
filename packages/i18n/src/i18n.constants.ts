import { InjectionToken } from '@bunavel/core';
import type { I18nRuntime } from './i18n-runtime';
import type { I18nModuleOptions } from './interfaces/module-options.interface';

/** The module's options, as given to forRoot(). */
export const I18N_OPTIONS = new InjectionToken<I18nModuleOptions>('I18N_OPTIONS');

/** @internal The loaded catalogs and the language state behind I18nService. */
export const I18N_RUNTIME = new InjectionToken<I18nRuntime>('I18N_RUNTIME');

export const DEFAULT_TYPES_MODULE = 'bunavel/i18n';
export const DEFAULT_VALIDATION_PREFIX = 'validation';
