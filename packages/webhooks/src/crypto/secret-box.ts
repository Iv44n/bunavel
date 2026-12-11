import { WebhooksConfigError, WebhooksError } from '../errors';
import { fromBase64, fromHex, fromUtf8, sha256Hex, toBase64, utf8 } from '../utils/bytes';

const SEALED = 'enc:v1:';

interface BoxKey {
  id: string;
  key: CryptoKey;
}

/** A 32-byte key from base64 or 64 hex characters. */
export function parseEncryptionKey(text: string, index: number): Uint8Array<ArrayBuffer> {
  const t = typeof text === 'string' ? text.trim() : '';
  const bytes = (/^[0-9a-fA-F]{64}$/.test(t) ? fromHex(t) : undefined) ?? fromBase64(t);

  if (!bytes || bytes.length !== 32)
    throw new WebhooksConfigError(
      `WebhooksModule: encryption.keys[${index}] must be 32 bytes, as base64 or 64 hex characters (openssl rand -base64 32)`,
    );

  return bytes;
}

/**
 * Seals endpoint secrets at rest with AES-256-GCM (WebCrypto). The first key encrypts; any
 * key decrypts, found by its id in the sealed value, so keys rotate by putting a new one
 * first and re-sealing (`WebhookEndpoints.reencryptSecrets()`) before dropping the old one.
 *
 * Sealed values look like `enc:v1:<key id>:<iv>:<ciphertext>`. The endpoint id is the
 * additional authenticated data, so a sealed secret copied onto another endpoint fails to
 * open. Without keys, secrets are stored as they are, and sealed ones can't be opened.
 */
export class SecretBox {
  private keys: Promise<BoxKey[]> | undefined;

  constructor(private readonly raw: readonly string[]) {
    raw.forEach((k, i) => parseEncryptionKey(k, i));
  }

  get enabled(): boolean {
    return this.raw.length > 0;
  }

  private load(): Promise<BoxKey[]> {
    return (this.keys ??= Promise.all(
      this.raw.map(async (text, i) => {
        const bytes = parseEncryptionKey(text, i);
        const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [
          'encrypt',
          'decrypt',
        ]);

        return { id: sha256Hex(bytes).slice(0, 12), key };
      }),
    ));
  }

  /** True when `stored` is sealed with a key other than the first (or not sealed while keys exist). */
  async stale(stored: string): Promise<boolean> {
    if (!this.enabled) return false;

    if (!stored.startsWith(SEALED)) return true;

    const [first] = await this.load();

    return stored.slice(SEALED.length).split(':')[0] !== first!.id;
  }

  async seal(plain: string, aad: string): Promise<string> {
    if (!this.enabled) return plain;

    const [first] = await this.load();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: utf8(aad) },
      first!.key,
      utf8(plain),
    );

    return `${SEALED}${first!.id}:${toBase64(iv)}:${toBase64(new Uint8Array(ct))}`;
  }

  async open(stored: string, aad: string): Promise<string> {
    if (!stored.startsWith(SEALED)) return stored;

    const [id, ivText, ctText] = stored.slice(SEALED.length).split(':');
    const keys = await this.load();
    const match = keys.find((k) => k.id === id);

    if (!match)
      throw new WebhooksError(
        `an endpoint secret is sealed with key ${String(id)}, which isn't in encryption.keys`,
      );

    const iv = fromBase64(ivText ?? '');
    const ct = fromBase64(ctText ?? '');

    if (!iv || !ct) throw new WebhooksError('a sealed endpoint secret is malformed');

    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: utf8(aad) },
        match.key,
        ct,
      );

      return fromUtf8(new Uint8Array(plain));
    } catch (error) {
      throw new WebhooksError(
        'an endpoint secret failed to decrypt (tampered, or sealed for another endpoint)',
        {
          cause: error,
        },
      );
    }
  }
}
