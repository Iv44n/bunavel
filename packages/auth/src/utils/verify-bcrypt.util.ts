import { BCRYPT_MAX_BYTES } from '../auth.constants';

export async function verifyBcrypt(password: string, hash: string): Promise<boolean> {
  if (await Bun.password.verify(password, hash)) return true;

  // Cheap pre-check: a string of at most 24 chars is at most 72 UTF-8 bytes.
  if (password.length <= BCRYPT_MAX_BYTES / 3) return false;

  const bytes = new TextEncoder().encode(password);

  if (bytes.byteLength <= BCRYPT_MAX_BYTES) return false;

  return Bun.password.verify(bytes.subarray(0, BCRYPT_MAX_BYTES), hash);
}
