import type { Token } from '@bunavel/core';

/** A response as the store keeps it: status, the selected headers, and the uncompressed body. */
export interface StoredResponse {
  status: number;
  /** The reason phrase, when the response had one of its own. */
  statusText?: string;
  headers: Array<[string, string]>;
  body: Uint8Array;
}

/** What a key holds: a request in flight (`pending`), or a finished one with its response. */
export type IdempotencyRecord =
  | { state: 'pending'; fingerprint: string }
  | { state: 'done'; fingerprint: string; response: StoredResponse };

/** What `claim()` answers: the key is now this caller's, or what someone else left there. */
export type ClaimResult =
  | { claimed: true; token: string }
  | { claimed: false; record: IdempotencyRecord };

/**
 * Where keys live, shared by every instance. Times are in ms. Each method must be atomic:
 * - `claim`: take `key` if it is free, or if what it held has expired (a finished response
 *   past its ttl, or a pending claim past its lock), returning a token naming this claim;
 *   otherwise return what it holds.
 * - `complete`: store the response for `ttl`, only if `token` still holds the pending claim.
 * - `release`: free the key, only if `token` still holds the pending claim.
 * - `renew`: push a pending claim's lock to `lockMs` from now, only if `token` still holds it.
 */
export interface IdempotencyStore {
  claim(key: string, fingerprint: string, lockMs: number): Promise<ClaimResult>;
  get(key: string): Promise<IdempotencyRecord | undefined>;
  complete(key: string, token: string, response: StoredResponse, ttl: number): Promise<boolean>;
  release(key: string, token: string): Promise<boolean>;
  renew(key: string, token: string, lockMs: number): Promise<boolean>;
  /** One-time setup (a table, a PING), run at boot. */
  init?(): Promise<void>;
  /** Stops timers; run at shutdown. */
  close?(): Promise<void>;
}

/** A store built at boot from the app's providers (a `Sql` or `Redis` connection). */
export interface IdempotencyStoreFactory {
  readonly kind: string;
  create(resolve: <T>(token: Token<T>) => T | undefined): IdempotencyStore;
}
