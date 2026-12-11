import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { Encryption, EncryptionError, blindIndex, deriveKey, generateKey } from 'bunavel/auth';
import { z } from 'zod';
import {
  GOLDEN,
  SEQ_KEY_B64,
  SEQ_KEY_HEX,
  b64urlDecode,
  b64urlEncode,
  codeOf,
} from './fixtures/encryption-helpers';
describe('Encryption: round trips', () => {
  const enc = new Encryption({ keys: [{ id: 'k1', key: generateKey() }] });

  test('strings, unicode, empty, bytes and JSON come back as they went in', () => {
    for (const text of ['hello', '', 'héllo wörld 🎉 — ✓', '\u0000nul\u0000']) {
      const token = enc.encrypt(text);

      expect(token).toMatch(/^v1\.k1\.[A-Za-z0-9_-]+$/);
      expect(enc.decrypt(token)).toBe(text);
    }

    const bytes = crypto.getRandomValues(new Uint8Array(257));

    expect(enc.decryptBytes(enc.encrypt(bytes))).toEqual(bytes);
    const value = { id: 1, tags: ['a'], nested: { ok: true, n: null } };

    expect(enc.decryptJson(enc.encryptJson(value))).toEqual(value);
  });

  test('each encryption uses a fresh IV: the same input gives different tokens', () => {
    const seen = new Set(Array.from({ length: 200 }, () => enc.encrypt('same')));

    expect(seen.size).toBe(200);
  });

  test('big inputs: 16 MiB of bytes and a 4 MiB string', () => {
    const big = new Uint8Array(16 * 1024 * 1024);

    for (let i = 0; i < big.length; i += 65536) crypto.getRandomValues(big.subarray(i, i + 65536));

    const out = enc.decryptBytes(enc.encrypt(big));

    expect(out.byteLength).toBe(big.byteLength);
    expect(Bun.hash(out)).toBe(Bun.hash(big));
    const text = 'é'.repeat(2 * 1024 * 1024);

    expect(enc.decrypt(enc.encrypt(text))).toBe(text);
  });

  test('decryptJson checks a Standard Schema when given', () => {
    const User = z.object({ id: z.number() });
    const token = enc.encryptJson({ id: 7 });

    expect(enc.decryptJson(token, { schema: User })).toEqual({ id: 7 });
    expect(codeOf(() => enc.decryptJson(enc.encryptJson({ id: 'x' }), { schema: User }))).toBe(
      'invalid_content',
    );
    expect(codeOf(() => enc.decryptJson(enc.encrypt('not json')))).toBe('invalid_content');
    expect(codeOf(() => enc.decrypt(enc.encrypt(new Uint8Array([0xff, 0xfe]))))).toBe(
      'invalid_content',
    );
    expect(() => enc.encryptJson(undefined)).toThrow(TypeError);
  });
});

describe('Encryption: known vectors and interop', () => {
  test('decrypts a token made with crypto.subtle (format and AES-GCM are standard)', () => {
    for (const key of [SEQ_KEY_B64, SEQ_KEY_HEX, `base64:${SEQ_KEY_B64}`, `hex:${SEQ_KEY_HEX}`]) {
      const enc = new Encryption({ keys: [{ id: 'golden', key }] });

      expect(enc.decrypt(GOLDEN, { aad: 'row-7' })).toBe('attack at dawn');
    }
  });

  test('crypto.subtle decrypts what encrypt() made, with the header as aad', async () => {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const enc = new Encryption({ keys: [{ id: 'web', key: keyBytes }] });
    const token = enc.encrypt('interop', { aad: 'ctx' });
    const payload = b64urlDecode(token.split('.')[2]!);
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: payload.subarray(0, 12),
        additionalData: new TextEncoder().encode('v1.web.ctx'),
      },
      key,
      payload.subarray(12),
    );

    expect(new TextDecoder().decode(plain)).toBe('interop');
  });

  test('deriveKey is HKDF-SHA256 (RFC 5869 test case 1, first 32 bytes)', () => {
    const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
    const okm = deriveKey(new Uint8Array(22).fill(0x0b), {
      salt: hex('000102030405060708090a0b0c'),
      info: hex('f0f1f2f3f4f5f6f7f8f9'),
    });

    expect(Buffer.from(okm).toString('hex')).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf',
    );
    expect(deriveKey('secret', { info: 'a' })).not.toEqual(deriveKey('secret', { info: 'b' }));
    expect(deriveKey('secret', { info: 'a' })).toEqual(deriveKey('secret', { info: 'a' }));
    expect(() => deriveKey('')).toThrow(TypeError);
  });

  test('hash() is HMAC-SHA256 over context, NUL, value', () => {
    const key = SEQ_KEY_B64;
    const expected = (context: string, value: string) =>
      createHmac('sha256', Buffer.from(key, 'base64'))
        .update(`${context}\u0000${value}`)
        .digest('base64url');

    expect(blindIndex('ada@example.com', key)).toBe(expected('', 'ada@example.com'));
    const enc = new Encryption({ keys: [{ key: generateKey() }], hashKey: key });

    expect(enc.hash('ada@example.com')).toBe(blindIndex('ada@example.com', key));
    expect(enc.hash('ada@example.com', { context: 'users.email' })).toBe(
      expected('users.email', 'ada@example.com'),
    );
  });
});

describe('Encryption: tamper, wrong key, aad, format', () => {
  const enc = new Encryption({ keys: [{ id: 'k1', key: generateKey() }] });

  test('flipping any bit of any payload byte (IV, ciphertext or tag) fails as `failed`', () => {
    const token = enc.encrypt('integrity matters', { aad: 'row-1' });
    const [v, id, text] = token.split('.') as [string, string, string];
    const payload = b64urlDecode(text);

    for (let i = 0; i < payload.length; i++) {
      for (const bit of [0x01, 0x80]) {
        const copy = payload.slice();

        copy[i]! ^= bit;
        const forged = `${v}.${id}.${b64urlEncode(copy)}`;

        expect(codeOf(() => enc.decrypt(forged, { aad: 'row-1' }))).toBe('failed');
      }
    }

    expect(enc.decrypt(token, { aad: 'row-1' })).toBe('integrity matters');
  });

  test('a truncated or extended payload fails', () => {
    const token = enc.encrypt('x'.repeat(40));
    const payload = b64urlDecode(token.split('.')[2]!);
    const cut = `v1.k1.${b64urlEncode(payload.subarray(0, payload.length - 1))}`;
    const longer = `v1.k1.${b64urlEncode(new Uint8Array([...payload, 0]))}`;

    expect(codeOf(() => enc.decrypt(cut))).toBe('failed');
    expect(codeOf(() => enc.decrypt(longer))).toBe('failed');
  });

  test('aad mismatch, missing or extra aad all fail; bytes and string aad are the same', () => {
    const token = enc.encrypt('bound', { aad: 'user-1' });

    expect(codeOf(() => enc.decrypt(token, { aad: 'user-2' }))).toBe('failed');
    expect(codeOf(() => enc.decrypt(token))).toBe('failed');
    expect(codeOf(() => enc.decrypt(enc.encrypt('free'), { aad: 'x' }))).toBe('failed');
    expect(enc.decrypt(token, { aad: new TextEncoder().encode('user-1') })).toBe('bound');
  });

  test('a wrong key under the same id fails; an unknown id says unknown_key', () => {
    const token = enc.encrypt('secret');
    const sameId = new Encryption({ keys: [{ id: 'k1', key: generateKey() }] });

    expect(codeOf(() => sameId.decrypt(token))).toBe('failed');
    const other = new Encryption({ keys: [{ id: 'k2', key: generateKey() }] });

    expect(codeOf(() => other.decrypt(token))).toBe('unknown_key');
  });

  test('the header is authenticated: relabelling a token with another configured id fails', () => {
    const key = generateKey();
    const both = new Encryption({
      keys: [
        { id: 'a', key },
        { id: 'b', key },
      ],
    });
    const token = both.encrypt('label');

    expect(codeOf(() => both.decrypt(token.replace('v1.a.', 'v1.b.')))).toBe('failed');
  });

  test('bad formats are `malformed`, never echoing the token', () => {
    const good = enc.encrypt('ok');
    const payload = good.split('.')[2]!;
    const bad = [
      '',
      'v1',
      'v1.k1',
      'v2.k1.' + payload,
      'v1..' + payload,
      'v1.k 1.' + payload,
      'v1.k1.' + payload + '=',
      'v1.k1.' + payload.slice(0, 10), // shorter than IV + tag
      'v1.k1.' + payload.replace(/^./, '+'),
      'v1.k1.' + payload.slice(0, 20) + ' ' + payload.slice(20),
      'v1.k1.' + payload + 'A', // length % 4 === 1 after padding rules
      42 as unknown as string,
    ];

    for (const token of bad) {
      let error: unknown;

      try {
        enc.decrypt(token);
      } catch (e) {
        error = e;
      }

      expect(error).toBeInstanceOf(EncryptionError);
      expect((error as EncryptionError).code).toMatch(/^(malformed|failed)$/);

      if (typeof token === 'string' && token.length > 12)
        expect((error as Error).message).not.toContain(token);
    }
  });

  test('a non-canonical last character (same bytes, other spelling) is refused', () => {
    // Find a token whose payload length leaves stray bits in the last character.
    let token = enc.encrypt('a');

    while (token.split('.')[2]!.length % 4 === 0) token = enc.encrypt(`${token.length}`);

    const text = token.split('.')[2]!;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(text.at(-1)!);
    const twin = `v1.k1.${text.slice(0, -1)}${alphabet[last | 1]}`;

    expect(Buffer.from(twin.split('.')[2]!, 'base64url')).toEqual(Buffer.from(text, 'base64url'));
    expect(codeOf(() => enc.decrypt(twin))).toBe('malformed');
  });
});

describe('decryption errors leak nothing', () => {
  const enc = new Encryption({ keys: [{ id: 'k1', key: generateKey() }] });

  const errorOf = (fn: () => unknown): EncryptionError => {
    try {
      fn();
    } catch (error) {
      return error as EncryptionError;
    }

    throw new Error('did not throw');
  };

  test('bad JSON: a fixed message and no cause quoting the plaintext', () => {
    const error = errorOf(() => enc.decryptJson(enc.encrypt('{"ssn": 123-45-6789')));

    expect(error.code).toBe('invalid_content');
    expect(error.cause).toBeUndefined();
    expect(error.message).not.toContain('6789');
    expect(errorOf(() => enc.decrypt(enc.encrypt(new Uint8Array([0xff])))).cause).toBeUndefined();
  });

  test('schema failure: the issue count only, never keys, messages or values', () => {
    const Schema = z.object({ ssn: z.string().regex(/^x$/), tags: z.array(z.number()) });
    const error = errorOf(() =>
      enc.decryptJson(enc.encryptJson({ ssn: '123-45-6789', tags: ['secret-tag'] }), {
        schema: Schema,
      }),
    );

    expect(error.code).toBe('invalid_content');
    expect(error.message).toContain('failed its schema (2 issues)');
    expect(error.message).not.toContain('ssn');
    expect(error.message).not.toContain('tags');
    expect(error.message).not.toContain('6789');
    expect(error.message).not.toContain('secret-tag');
    expect(error.cause).toBeUndefined();
  });

  test('an async schema is refused without leaving an unhandled rejection', async () => {
    let unhandled = 0;
    const onUnhandled = () => unhandled++;

    process.on('unhandledRejection', onUnhandled);

    try {
      const schema = {
        '~standard': {
          version: 1 as const,
          vendor: 'test',
          validate: () => Promise.reject(new Error('async failure')),
        },
      };

      expect(() => enc.decryptJson(enc.encryptJson({}), { schema })).toThrow(/synchronous schema/);
      await Bun.sleep(10);
      expect(unhandled).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('a leading U+FEFF survives decryption; an empty aad is the same as none', () => {
    expect(enc.decrypt(enc.encrypt('\uFEFFbom'))).toBe('\uFEFFbom');
    expect(enc.decrypt(enc.encrypt('x', { aad: '' }))).toBe('x');
    expect(enc.decrypt(enc.encrypt('x'), { aad: new Uint8Array(0) })).toBe('x');
  });
});
