import { InjectionToken } from '@bunavel/core';
import type { ResolvedSessionOptions } from './interfaces/resolved-options.interface';

/** The module's resolved options. */
export const SESSION_OPTIONS = new InjectionToken<ResolvedSessionOptions>('SESSION_OPTIONS');

export const DEFAULT_TTL = 24 * 60 * 60 * 1000;
export const DEFAULT_COOKIE = 'sid';
/** Random bytes in a session id: 256 bits, 43 base64url characters. */
export const ID_BYTES = 32;
/** A cookie's value past this many bytes may be dropped by browsers (4096 for name and value). */
export const DEFAULT_COOKIE_MAX = 4000;
