import { InjectionToken } from '@bunavel/core';
import type { AuthModuleOptions } from './interfaces/auth-module-options.interface';
import type { BetterAuthLike } from './interfaces/better-auth-like.interface';

/** AuthModule's options. */
export const AUTH_OPTIONS = new InjectionToken<AuthModuleOptions>('AUTH_OPTIONS');

export const BETTER_AUTH = new InjectionToken<BetterAuthLike>('BETTER_AUTH');

export const POLICY = Symbol.for('bunavel:policy');

export const IS_PUBLIC = Symbol.for('bunavel:auth:public');

/**
 * @internal The synchronous core of authorize() for an already-resolved user, used by @Can()
 * guards. Symbol-keyed so it stays off Gate's public API.
 */
export const AUTHORIZE_USER: unique symbol = Symbol.for('bunavel:gate:authorize-user');

export const SESSION = Symbol.for('bunavel:auth:better-auth-session');

/** The headers that carry credentials, copied for an auth server off HTTP (see credentialHeaders). */
export const CREDENTIAL_HEADERS: readonly string[] = ['authorization', 'cookie'];

// Bun.password's defaults (it doesn't export them): argon2 m=65536,t=2,p=1; bcrypt cost 10.
export const ARGON2_MEMORY_COST = 65536;
export const ARGON2_TIME_COST = 2;
export const BCRYPT_COST = 10;

export const ARGON2_PREFIX = /^\$(argon2id|argon2i|argon2d)\$/;
export const ARGON2 = /^\$(argon2id|argon2i|argon2d)\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$/;
// $2x$ is deliberately absent: it marks crypt_blowfish's sign-extension bug, which
// Bun would verify as $2a$ and get wrong for non-ASCII passwords.
export const BCRYPT_PREFIX = /^\$2[aby]\$/;
export const BCRYPT = /^\$2[aby]\$(\d\d)\$/;
/** Classic bcrypt reads at most this many bytes; Bun pre-hashes longer input with SHA-512 instead. */
export const BCRYPT_MAX_BYTES = 72;
export const UINT32_MAX = 4294967295;
export const ARGON2_ALGORITHMS: readonly string[] = ['argon2id', 'argon2i', 'argon2d'];
