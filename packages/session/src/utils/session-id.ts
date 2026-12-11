import { ID_BYTES } from '../session.constants';

const ID = /^[A-Za-z0-9_-]{43}$/;

/** A new session id: 256 random bits from crypto.getRandomValues, base64url (43 characters). */
export function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(ID_BYTES));

  return Buffer.from(bytes).toString('base64url');
}

/** Whether a string has a session id's shape (a signed cookie still has to verify it). */
export const isSessionId = (id: string): boolean => ID.test(id);

/**
 * What a store keys a session by: a SHA-256 of its id, so a leaked table or keyspace holds
 * no usable session ids.
 */
export const hashId = (id: string): string =>
  new Bun.CryptoHasher('sha256').update(id).digest('base64url');
