import { expect } from 'bun:test';
import { JwtError, JwtService, type JwtErrorCode, type JwtVerifyOptions } from 'bunavel/auth';

const enc = new TextEncoder();

export const b64 = (value: string | Uint8Array) => Buffer.from(value).toString('base64url');
export const SECRET = 'a-shared-secret-of-thirty-two-bytes!';
export const now = () => Math.floor(Date.now() / 1000);

/** A token with any header and payload, HMAC-signed with `secret` (or a given signature). */
export async function forge(
  header: Record<string, unknown>,
  payload: unknown,
  secret: string | Uint8Array<ArrayBuffer> = SECRET,
  hash = 'SHA-256',
): Promise<string> {
  const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(payload))}`;
  const raw = typeof secret === 'string' ? enc.encode(secret) : secret;
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(input)));

  return `${input}.${b64(mac)}`;
}

export const hs = new JwtService({ keys: [{ alg: 'HS256', key: SECRET }] });

export async function rejects(
  token: Promise<string> | string,
  code: JwtErrorCode,
  options?: JwtVerifyOptions,
  jwt = hs,
): Promise<JwtError> {
  const error = await jwt.verify(await token, options).then(
    () => undefined,
    (e: unknown) => e,
  );

  expect(error).toBeInstanceOf(JwtError);
  expect((error as JwtError).code).toBe(code);

  return error as JwtError;
}
