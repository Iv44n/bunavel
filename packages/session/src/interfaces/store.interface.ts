import type { Token } from '@bunavel/core';

/** What a store keeps for one session. Times are epoch ms. */
export interface SessionRecord {
  data: Record<string, unknown>;
  /** Flash messages by type, read once. */
  flash?: Record<string, unknown[]>;
  /** When the session was created (or last regenerated): the absolute timeout counts from here. */
  createdAt: number;
  /** When it was last saved or touched: the idle timeout counts from here. */
  lastSeen: number;
}

/**
 * Where server-side sessions live. `id` is the session id from the cookie (stores should keep
 * a hash of it, not the id itself); `ttl` in ms is how long the entry may live from now.
 *
 * `update` and `touch` change a session only if it still exists: a request that loaded a
 * session before a logout (or a regenerate) elsewhere finished must not bring it back.
 */
export interface SessionStore {
  get(id: string): Promise<SessionRecord | undefined>;
  /** Stores a new session (a fresh id). */
  create(id: string, record: SessionRecord, ttl: number): Promise<void>;
  /** Replaces an existing session's record; false (and nothing written) when it is gone. */
  update(id: string, record: SessionRecord, ttl: number): Promise<boolean>;
  /** Extends an existing session's expiry and sets its lastSeen, data untouched; false when gone. */
  touch(id: string, lastSeen: number, ttl: number): Promise<boolean>;
  destroy(id: string): Promise<void>;
  /** One-time setup (a table, a PING), run at boot. */
  init?(): Promise<void>;
  /** Stops timers; run at shutdown. */
  close?(): Promise<void>;
}

/** A store built at boot from the app's providers (a `Sql` or `Redis` connection). */
export interface SessionStoreFactory {
  readonly kind: string;
  create(resolve: <T>(token: Token<T>) => T | undefined): SessionStore | CookieStoreMarker;
}

/** The cookie-only store: the session lives, encrypted, in the cookie itself. @internal */
export interface CookieStoreMarker {
  readonly kind: 'cookie';
  /** Largest cookie value, in bytes. */
  readonly maxSize: number;
}
