import type { ResolvedKey } from './import-jwt-key.util';
import { safeEqual } from './encryption-key.util';

/**
 * Whether `signature` is `key`'s over `data`. HMAC signs again and compares with safeEqual
 * (node:crypto's timingSafeEqual): WebCrypto's HMAC verify isn't documented to be
 * constant-time. ECDSA and Ed25519 signatures have a fixed length; anything else (a DER-encoded
 * ECDSA signature, say) is refused before WebCrypto sees it.
 * @internal
 */
export async function verifySignature(
  key: ResolvedKey,
  data: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (key.spec.kty === 'oct') {
    const expected = await crypto.subtle.sign(key.spec.signParams, key.verifier, data);

    return safeEqual(new Uint8Array(expected), signature);
  }

  if (key.spec.signatureBytes !== undefined && signature.byteLength !== key.spec.signatureBytes)
    return false;

  try {
    return await crypto.subtle.verify(key.spec.signParams, key.verifier, signature, data);
  } catch {
    return false;
  }
}
