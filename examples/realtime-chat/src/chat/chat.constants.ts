/** Where `ConnectionGuard` keeps the session a connection was opened with (`client.state`). */
export const SESSION_HASH = Symbol('session-hash');

/** Rooms one connection may be in at once. */
export const MAX_ROOMS_PER_CONNECTION = 20;

/** The close code for a connection whose session was signed out. */
export const SIGNED_OUT_CLOSE_CODE = 4401;
