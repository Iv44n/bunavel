import type {
  CookieStoreMarker,
  SessionRecord,
  SessionStoreFactory,
} from '../interfaces/store.interface';
import { DEFAULT_COOKIE_MAX } from '../session.constants';

export interface CookieStoreOptions {
  /** Largest cookie value, in bytes; saving a larger session throws. Default 4000. */
  maxSize?: number;
}

/**
 * Sessions kept in the cookie itself, encrypted with AES-256-GCM (Web Crypto), for small
 * sessions without a server-side store. Nothing to look up, so reading costs one decryption
 * and no round trip. The trade-offs: the whole session travels with every request (keep it
 * under about 4 KB), `destroy()` can only ask the browser to drop the cookie (a copy taken
 * earlier stays valid until it expires: the record's own ttl, checked on load), and two tabs
 * writing at once keep whichever response came last.
 */
export function cookieStore(options: CookieStoreOptions = {}): SessionStoreFactory {
  const maxSize = options.maxSize ?? DEFAULT_COOKIE_MAX;

  if (!Number.isInteger(maxSize) || maxSize < 256)
    throw new TypeError('cookieStore: maxSize must be an integer >= 256');

  const marker: CookieStoreMarker = { kind: 'cookie', maxSize };

  return { kind: 'cookie', create: () => marker };
}

export const isCookieStore = (s: unknown): s is CookieStoreMarker =>
  typeof s === 'object' &&
  s !== null &&
  (s as CookieStoreMarker).kind === 'cookie' &&
  typeof (s as CookieStoreMarker).maxSize === 'number';

const enc = new TextEncoder();
const dec = new TextDecoder();

/**
 * Encrypts and decrypts session records for the cookie store. One AES-GCM key per secret,
 * derived with HKDF-SHA256, so the signing secret is never used as an encryption key
 * directly. The session id is the additional data: a ciphertext can't be moved to another id.
 * @internal
 */
export class CookieCodec {
  private keys: Promise<CryptoKey[]> | undefined;

  constructor(private readonly secrets: string[]) {}

  async encrypt(id: string, record: SessionRecord): Promise<string> {
    const [key] = await this.derived();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(id) },
      key!,
      enc.encode(JSON.stringify(record)),
    );
    const out = new Uint8Array(12 + sealed.byteLength);

    out.set(iv);
    out.set(new Uint8Array(sealed), 12);

    return Buffer.from(out).toString('base64url');
  }

  /** The record, or undefined when no key opens it (tampered with, or a dropped key). */
  async decrypt(id: string, sealed: string): Promise<SessionRecord | undefined> {
    const bytes = Buffer.from(sealed, 'base64url');

    if (bytes.byteLength < 12 + 16) return undefined;

    const iv = bytes.subarray(0, 12);
    const body = bytes.subarray(12);

    for (const key of await this.derived()) {
      try {
        const plain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv, additionalData: enc.encode(id) },
          key,
          body,
        );
        const record = JSON.parse(dec.decode(plain)) as SessionRecord;

        return typeof record === 'object' && record !== null && typeof record.data === 'object'
          ? record
          : undefined;
      } catch {
        // Not this key; try the next.
      }
    }

    return undefined;
  }

  private derived(): Promise<CryptoKey[]> {
    return (this.keys ??= Promise.all(
      this.secrets.map(async (secret) => {
        const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, [
          'deriveKey',
        ]);

        return crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: enc.encode('bunavel-session'),
            info: enc.encode('cookie-store aes-256-gcm'),
          },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        );
      }),
    ));
  }
}
