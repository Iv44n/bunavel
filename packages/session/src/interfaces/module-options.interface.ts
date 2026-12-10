import type { ModuleImport, StandardSchemaV1, Token } from '@bunavel/core';
import type { CookieStoreMarker, SessionStore, SessionStoreFactory } from './store.interface';

export type Awaitable<T> = T | Promise<T>;

/**
 * The session's data, app-wide. Augment it to type `session(ctx).get()` everywhere:
 *
 *   declare module 'bunavel/session' {
 *     interface SessionData { userId: string; cart: string[] }
 *   }
 */
// biome-ignore lint: augmented by apps
export interface SessionData {}

/** The session cookie's attributes. */
export interface SessionCookieOptions {
  /** Default `'sid'`. */
  name?: string;
  /**
   * Lifetime in seconds (Bun's cookie unit). Default: the session's `ttl`. `null` makes a
   * browser-session cookie (no Max-Age: gone when the browser closes).
   */
  maxAge?: number | null;
  /** Default `'lax'`. */
  sameSite?: 'strict' | 'lax' | 'none';
  /** Default: when NODE_ENV is 'production'. */
  secure?: boolean;
  /** Default true: page scripts can't read the id. */
  httpOnly?: boolean;
  domain?: string;
  /** Default `'/'`. */
  path?: string;
  /** CHIPS: a cookie partitioned by the top-level site (needs `secure`). */
  partitioned?: boolean;
}

export interface SessionModuleOptions {
  /** Where sessions live. Default `memoryStore()`: one process only. */
  store?: SessionStore | SessionStoreFactory | CookieStoreMarker;
  /** Signs the cookie (each at least 32 characters). */
  secret?: string;
  /**
   * Keys, newest first: the first signs, every one verifies (and decrypts, for the cookie
   * store). To rotate, put the new key first; a cookie signed with an older key is re-signed
   * the next time its session is read. Drop the oldest once its cookies have expired.
   */
  secrets?: string[];
  cookie?: SessionCookieOptions;
  /** How long an unchanged session lives, in ms. Default 24 hours. */
  ttl?: number;
  /** Re-send the cookie and extend the session on every response that has one. Default false. */
  rolling?: boolean;
  /** Save new sessions nobody wrote to (gives every visitor a cookie). Default false. */
  saveUninitialized?: boolean;
  /** End sessions unused for this long, in ms, whatever `ttl` says. */
  idleTimeout?: number;
  /** End sessions this old, in ms, however active. `regenerate()` restarts the clock. */
  absoluteTimeout?: number;
  /**
   * A Standard Schema (zod...) for the data: checked on save (a failure throws) and on load
   * (data that no longer fits starts a fresh session).
   */
  schema?: StandardSchemaV1;
}

export interface SessionModuleAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => Awaitable<SessionModuleOptions>;
}
