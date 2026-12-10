/** What happened to a keyed request. */
export type IdempotencyEventType =
  | 'claimed'
  | 'replayed'
  | 'conflict'
  | 'mismatch'
  | 'stored'
  | 'released'
  | 'store-failed'
  /** A renewal found the claim gone (expired, taken over): another request may run the key. */
  | 'lost'
  /** A renewal failed (the store is unreachable); the claim expires after lockTimeout. */
  | 'renew-failed'
  /** A handler outlived its response by maxHeldWork: renewal stopped, the lock will expire. */
  | 'abandoned';

export interface IdempotencyEvent {
  type: IdempotencyEventType;
  /** The key as the client sent it. */
  key: string;
  /** The scope it belongs to ('' when anonymous). */
  scope: string;
  method: string;
  /** The route's path pattern. */
  route: string;
  requestId: string | undefined;
  /** The response status (stored, replayed, released). */
  status?: number;
  /** Why a key was released, or what failed. */
  reason?: string;
  error?: unknown;
}
