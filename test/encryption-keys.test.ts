import { describe, expect, test } from 'bun:test';
import { Bunavel, Injectable, Module, inject } from 'bunavel';
import {
  Encryption,
  EncryptionModule,
  blindIndex,
  decrypt,
  decryptBytes,
  decryptJson,
  deriveKey,
  deriveKeyFromPassphrase,
  encrypt,
  encryptJson,
  generateKey,
  keysFromEnv,
  needsReencrypt,
  safeEqual,
} from 'bunavel/auth';
import { codeOf } from './fixtures/encryption-helpers';

describe('Encryption: rotation', () => {
  const oldKey = { id: '2024', key: generateKey() };
  const newKey = { id: '2025', key: generateKey('hex') };

  test('new tokens use the current key; old ones still decrypt and need re-encrypting', () => {
    const before = new Encryption({ keys: [oldKey] });
    const token = before.encrypt('pii', { aad: 'row' });
    const after = new Encryption({ keys: [newKey, oldKey] });

    expect(after.currentKeyId).toBe('2025');
    expect(after.decrypt(token, { aad: 'row' })).toBe('pii');
    expect(after.needsReencrypt(token)).toBe(true);
    const fresh = after.reencrypt(token, { aad: 'row' });

    expect(fresh.startsWith('v1.2025.')).toBe(true);
    expect(after.needsReencrypt(fresh)).toBe(false);
    expect(after.reencrypt(fresh, { aad: 'row' })).toBe(fresh);
    // Once re-encrypted, the old key can go.
    expect(new Encryption({ keys: [newKey] }).decrypt(fresh, { aad: 'row' })).toBe('pii');
  });

  test('current picks a key other than the first', () => {
    const enc = new Encryption({ keys: [newKey, oldKey], current: '2024' });

    expect(enc.encrypt('x').startsWith('v1.2024.')).toBe(true);
    expect(() => new Encryption({ keys: [newKey], current: 'nope' })).toThrow(/current is 'nope'/);
  });

  test('ids default to a fingerprint of the key; duplicates and bad ids are refused', () => {
    const key = generateKey();
    const a = new Encryption({ keys: [{ key }] });
    const b = new Encryption({ keys: [{ key }] });

    expect(a.currentKeyId).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(a.currentKeyId).toBe(b.currentKeyId);
    expect(b.decrypt(a.encrypt('same key'))).toBe('same key');
    expect(
      () =>
        new Encryption({
          keys: [
            { id: 'x', key },
            { id: 'x', key },
          ],
        }),
    ).toThrow(/two keys have the id 'x'/);
    expect(() => new Encryption({ keys: [{ id: 'a.b', key }] })).toThrow(/id must be/);
    expect(() => new Encryption({ keys: [] })).toThrow(/at least one key/);
  });

  test('hash() needs hashKey, and stays stable across rotation with it', () => {
    const hashKey = deriveKey('app secret', { info: 'blind-index' });
    const h1 = new Encryption({ keys: [oldKey], hashKey }).hash('ada');
    const h2 = new Encryption({ keys: [newKey, oldKey], hashKey }).hash('ada');

    expect(h1).toBe(h2);
    expect(blindIndex('ada', hashKey)).toBe(h1);
    expect(() => new Encryption({ keys: [oldKey] }).hash('ada')).toThrow(
      /hash\(\) needs a hashKey.*deriveKey\(secret, \{ info: 'blind-index' \}\)/,
    );
  });

  test('reencrypt() verifies a token already under the current key', () => {
    const enc = new Encryption({ keys: [newKey] });
    const token = enc.encrypt('v', { aad: 'row' });

    expect(enc.reencrypt(token, { aad: 'row' })).toBe(token);
    expect(codeOf(() => enc.reencrypt(token, { aad: 'other' }))).toBe('failed');
    const payload = token.split('.')[2]!;
    const forged = `v1.2025.${payload.slice(0, -2)}${payload.at(-2) === 'A' ? 'B' : 'A'}${payload.at(-1)}`;

    expect(codeOf(() => enc.reencrypt(forged, { aad: 'row' }))).toMatch(/failed|malformed/);
  });
});

describe('hash(), keys and helpers', () => {
  test('hash() is deterministic, contextual and 43 base64url characters', () => {
    const enc = new Encryption({ keys: [{ key: generateKey() }], hashKey: generateKey() });

    expect(enc.hash('a')).toBe(enc.hash('a'));
    expect(enc.hash('a')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(enc.hash('a')).not.toBe(enc.hash('b'));
    expect(enc.hash('a', { context: 'x' })).not.toBe(enc.hash('a', { context: 'y' }));
    expect(enc.hash('a', { context: '' })).toBe(enc.hash('a'));
    expect(enc.hash(new TextEncoder().encode('a'))).toBe(enc.hash('a'));
    expect(() => enc.hash('a', { context: 'x\u0000y' })).toThrow(TypeError);
  });

  test('keys: base64, base64url, hex, prefixed and bytes; wrong sizes are refused clearly', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const forms = [
      bytes,
      Buffer.from(bytes).toString('base64'),
      Buffer.from(bytes).toString('base64url'),
      Buffer.from(bytes).toString('hex'),
      `  ${Buffer.from(bytes).toString('base64')}\n`,
    ];
    const tokens = forms.map((key) => new Encryption({ keys: [{ id: 'k', key }] }).encrypt('v'));

    for (const key of forms)
      for (const t of tokens)
        expect(new Encryption({ keys: [{ id: 'k', key }] }).decrypt(t)).toBe('v');

    for (const key of [
      'short',
      'A'.repeat(40),
      new Uint8Array(16),
      Buffer.alloc(31).toString('hex'),
    ])
      expect(() => new Encryption({ keys: [{ key }] })).toThrow(/must be 32 bytes/);

    const secret = generateKey();

    expect(() => new Encryption({ keys: [{ key: secret.slice(0, 20) }] })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(secret.slice(0, 20)) }),
    );
  });

  test('generateKey() encodings', () => {
    expect(Buffer.from(generateKey(), 'base64')).toHaveLength(32);
    expect(generateKey('hex')).toMatch(/^[0-9a-f]{64}$/);
    expect(generateKey('base64url')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateKey()).not.toBe(generateKey());
  });

  test('deriveKeyFromPassphrase: scrypt, salted, checked', () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const a = deriveKeyFromPassphrase('correct horse', salt, { cost: 2 ** 14 });

    expect(a).toHaveLength(32);
    expect(deriveKeyFromPassphrase('correct horse', salt, { cost: 2 ** 14 })).toEqual(a);
    expect(deriveKeyFromPassphrase('correct horsf', salt, { cost: 2 ** 14 })).not.toEqual(a);
    expect(() => deriveKeyFromPassphrase('pw', 'short')).toThrow(/at least 16 bytes/);
    expect(() => deriveKeyFromPassphrase('', salt)).toThrow(/non-empty/);
    expect(() => deriveKeyFromPassphrase('pw', salt, { cost: 1000 })).toThrow(/power of 2/);
    // Usable as an encryption key.
    expect(decrypt(encrypt('x', a), a)).toBe('x');
  });

  test('plain functions share the format with Encryption', () => {
    const k1 = { id: 'k1', key: generateKey() };
    const k2 = { id: 'k2', key: generateKey() };
    const token = encrypt('plain', [k1], { aad: 'a' });
    const enc = new Encryption({ keys: [k2, k1] });

    expect(enc.decrypt(token, { aad: 'a' })).toBe('plain');
    expect(decrypt(enc.encrypt('back'), [k2, k1])).toBe('back');
    expect(decryptBytes(encrypt(new Uint8Array([1, 2]), k1), k1)).toEqual(new Uint8Array([1, 2]));
    expect(decryptJson<{ a: number }>(encryptJson({ a: 1 }, k1.key), k1.key)).toEqual({ a: 1 });
    expect(needsReencrypt(token, [k2, k1])).toBe(true);
    expect(needsReencrypt(token, [k1])).toBe(false);
  });

  test('keysFromEnv parses id:key pairs, prefixed and bare keys', () => {
    const a = generateKey();
    const b = generateKey('hex');

    expect(keysFromEnv(`2025:${a}, 2024:${b}`)).toEqual([
      { id: '2025', key: a },
      { id: '2024', key: b },
    ]);
    expect(keysFromEnv(`base64:${a}`)).toEqual([{ key: `base64:${a}` }]);
    expect(keysFromEnv(b)).toEqual([{ key: b }]);
    expect(() => keysFromEnv(undefined, 'APP_KEYS')).toThrow(/APP_KEYS is empty/);
  });

  test('safeEqual compares strings and bytes; refuses lone surrogates and other types', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual(new Uint8Array([1]), new Uint8Array([1]))).toBe(true);
    expect(safeEqual('é', new TextEncoder().encode('é'))).toBe(true);
    // Both would encode to U+FFFD and compare equal.
    expect(safeEqual('a\uD800', 'a\uDC00')).toBe(false);
    expect(safeEqual('a\uD800', 'a\uD800')).toBe(false);
    expect(safeEqual('a\uD800', new TextEncoder().encode('a\uFFFD'))).toBe(false);
    expect(() => safeEqual(42 as never, 'a')).toThrow(/must be a string or a Uint8Array/);
    expect(() => safeEqual('a', null as never)).toThrow(TypeError);
  });
});

describe('EncryptionModule', () => {
  test('forRoot() provides Encryption globally', async () => {
    const key = generateKey();

    @Injectable()
    class Vault {
      readonly enc = inject(Encryption);
    }
    @Module({ providers: [Vault] })
    class Feature {}
    @Module({ imports: [EncryptionModule.forRoot({ keys: [{ id: 'm', key }] }), Feature] })
    class AppModule {}
    await using ctx = await Bunavel.createApplicationContext(AppModule);
    const token = ctx.get(Vault).enc.encrypt('di');

    expect(new Encryption({ keys: [{ id: 'm', key }] }).decrypt(token)).toBe('di');
  });

  test('forRootAsync() builds it from injected config; bad keys fail the boot', async () => {
    const key = generateKey();

    @Module({
      imports: [EncryptionModule.forRootAsync({ useFactory: async () => ({ keys: [{ key }] }) })],
    })
    class AppModule {}
    await using ctx = await Bunavel.createApplicationContext(AppModule);
    expect(ctx.get(Encryption).decrypt(ctx.get(Encryption).encrypt('ok'))).toBe('ok');

    @Module({
      imports: [EncryptionModule.forRootAsync({ useFactory: () => ({ keys: [{ key: 'bad' }] }) })],
    })
    class Broken {}
    await expect(Bunavel.createApplicationContext(Broken, { logger: false })).rejects.toThrow(
      /must be 32 bytes/,
    );
  });
});

describe('regressions', () => {
  test('a key prefix names the only encoding read', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const hex = Buffer.from(bytes).toString('hex');
    const b64 = Buffer.from(bytes).toString('base64');

    expect(new Encryption({ keys: [{ id: 'k', key: `hex:${hex}` }] }).currentKeyId).toBe('k');
    expect(new Encryption({ keys: [{ id: 'k', key: `base64:${b64}` }] }).currentKeyId).toBe('k');
    // Base64 text of 32 bytes under hex:, and 64 hex characters under base64: (48 bytes).
    expect(() => new Encryption({ keys: [{ key: `hex:${b64}` }] })).toThrow(/32 bytes/);
    expect(() => new Encryption({ keys: [{ key: `base64:${hex}` }] })).toThrow(/32 bytes/);
  });

  test('deriveKey takes raw secret bytes: a string is its UTF-8, not a decoded key', () => {
    const b64 = generateKey();

    expect(deriveKey(b64)).toEqual(deriveKey(new TextEncoder().encode(b64)));
    expect(deriveKey(b64)).not.toEqual(deriveKey(new Uint8Array(Buffer.from(b64, 'base64'))));
    expect(() => deriveKey(42 as never)).toThrow(TypeError);
  });

  test('deriveKeyFromPassphrase refuses costs that only look like powers of two in int32', () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));

    // 2^32 + 2^14: (N & (N - 1)) is 0 after int32 truncation, but it isn't a power of two.
    expect(() => deriveKeyFromPassphrase('pw', salt, { cost: 2 ** 32 + 2 ** 14 })).toThrow(
      /power of 2/,
    );
    expect(() => deriveKeyFromPassphrase('pw', salt, { cost: 2 ** 60 })).toThrow();
  });

  test('needsReencrypt (plain) only parses the header; text keys are cached', () => {
    const k1 = { id: 'k1', key: generateKey() };
    const token = encrypt('x', [k1]);

    expect(needsReencrypt(token, [{ id: 'k2', key: 'not even a key' }])).toBe(true);
    expect(needsReencrypt(token, [k1])).toBe(false);
    expect(needsReencrypt(token, k1.key)).toBe(true); // fingerprint id, not 'k1'
    expect(codeOf(() => needsReencrypt('nope', [k1]))).toBe('malformed');
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    const t = encrypt('bytes', keyBytes);

    keyBytes.fill(0); // byte keys aren't cached: the change is seen
    expect(codeOf(() => decrypt(t, keyBytes))).toMatch(/failed|unknown_key/);
  });
});
