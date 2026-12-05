import { InjectionToken } from '@bunavel/core';
import type { AuthModuleOptions } from './auth.module';

/** AuthModule's options (own file so guards can inject it without an import cycle). */
export const AUTH_OPTIONS = new InjectionToken<AuthModuleOptions>('AUTH_OPTIONS');
