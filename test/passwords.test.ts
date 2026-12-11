import { describe, expect, test } from 'bun:test';
import { Bunavel, Injectable, Module, inject } from 'bunavel';
import {
  Passwords,
  PasswordsModule,
  hashPassword,
  needsRehash,
  passwordHashAlgorithm,
  verifyPassword,
  type PasswordHashOptions,
} from 'bunavel/auth';

// Cheap parameters keep the suite fast; defaults are covered where it matters.
const fast = { memoryCost: 8, timeCost: 1 } as const;

describe('hashPassword / verifyPassword', () => {
  test('default is argon2id with Bun defaults, and verifies', async () => {
    const hash = await hashPassword('correct horse');

    expect(hash).toStartWith('$argon2id$v=19$m=65536,t=2,p=1$');
    expect(await verifyPassword('correct horse', hash)).toBe(true);
    expect(await verifyPassword('wrong horse', hash)).toBe(false);
    expect(needsRehash(hash)).toBe(false);
  });

  test('salted: the same password hashes differently each time', async () => {
    const [a, b] = await Promise.all([hashPassword('pw', fast), hashPassword('pw', fast)]);

    expect(a).not.toBe(b);
    expect(await verifyPassword('pw', a)).toBe(true);
    expect(await verifyPassword('pw', b)).toBe(true);
  });

  test('bcrypt option', async () => {
    const hash = await hashPassword('pw', { algorithm: 'bcrypt', cost: 4 });

    expect(hash).toStartWith('$2b$04$');
    expect(await verifyPassword('pw', hash)).toBe(true);
    expect(await verifyPassword('nope', hash)).toBe(false);
  });

  test('bcrypt does not truncate past 72 bytes', async () => {
    const long = 'a'.repeat(100);
    const hash = await hashPassword(long, { algorithm: 'bcrypt', cost: 4 });

    expect(await verifyPassword(long, hash)).toBe(true);
    expect(await verifyPassword('a'.repeat(72), hash)).toBe(false);
  });

  test('argon2i / argon2d hashes are produced and verified', async () => {
    const i = await hashPassword('pw', { algorithm: 'argon2i', ...fast });
    const d = await hashPassword('pw', { algorithm: 'argon2d', ...fast });

    expect(i).toStartWith('$argon2i$');
    expect(d).toStartWith('$argon2d$');
    expect(await verifyPassword('pw', i)).toBe(true);
    expect(await verifyPassword('pw', d)).toBe(true);
  });

  test('verify accepts $2a$ and $2y$ bcrypt variants (PHP, older libraries)', async () => {
    const hash = await hashPassword('pw', { algorithm: 'bcrypt', cost: 4 });

    expect(await verifyPassword('pw', hash.replace('$2b$', '$2a$'))).toBe(true);
    expect(await verifyPassword('pw', hash.replace('$2b$', '$2y$'))).toBe(true);
  });

  test('empty password or hash never matches; hashing an empty password throws', async () => {
    const hash = await hashPassword('pw', fast);

    expect(await verifyPassword('', hash)).toBe(false);
    expect(await verifyPassword('pw', '')).toBe(false);
    await expect(hashPassword('')).rejects.toThrow();
  });

  test('an unknown hash format throws instead of reading as a wrong password', async () => {
    await expect(verifyPassword('pw', 'abcd:1234')).rejects.toThrow(/not argon2 or bcrypt/);
    await expect(verifyPassword('pw', '$argon2id$garbage')).rejects.toThrow();
  });

  test('no Unicode normalization: NFC and NFD differ', async () => {
    const hash = await hashPassword('café', fast);

    expect(await verifyPassword('café', hash)).toBe(true);
    expect(await verifyPassword('café', hash)).toBe(false);
  });
});

describe('review fixes', () => {
  // Openwall crypt_blowfish test vector: classic bcrypt reads only the first 72 bytes.
  const OPENWALL_HASH = '$2a$05$abcdefghijklmnopqrstuu5s2v8.iXieOjg/.AySBTTZIIVFJeBui';
  const OPENWALL_PASSWORD =
    '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789chars after 72 are ignored';

  test('imported bcrypt hashes verify passwords longer than 72 bytes (truncated like PHP/Node)', async () => {
    expect(OPENWALL_PASSWORD.length).toBeGreaterThan(72);
    expect(await verifyPassword(OPENWALL_PASSWORD, OPENWALL_HASH)).toBe(true);
    expect(await verifyPassword(OPENWALL_PASSWORD.slice(0, 72), OPENWALL_HASH)).toBe(true);
    // A difference inside the first 72 bytes still fails.
    expect(await verifyPassword('X' + OPENWALL_PASSWORD.slice(1), OPENWALL_HASH)).toBe(false);
  });

  test('the 72-byte cut is in UTF-8 bytes, not characters', async () => {
    const password = '€'.repeat(30); // 30 chars, 90 bytes
    const first72 = new TextEncoder().encode(password).subarray(0, 72); // = 24 euro signs
    // Bun hashes input of at most 72 bytes as-is, i.e. exactly what classic bcrypt does.
    const imported = await Bun.password.hash(first72, { algorithm: 'bcrypt', cost: 4 });

    expect(await verifyPassword(password, imported)).toBe(true);
    expect(await verifyPassword('€'.repeat(23), imported)).toBe(false);
  });

  test('unknown algorithms and out-of-range argon2 costs fail at construction', () => {
    // As if read from untyped config.
    const scrypt = { algorithm: 'scrypt' } as unknown as PasswordHashOptions;

    expect(() => new Passwords(scrypt)).toThrow(/unknown algorithm 'scrypt'/);
    expect(() => new Passwords({ memoryCost: 2 ** 32 })).toThrow(RangeError);
    expect(() => new Passwords({ timeCost: 2 ** 32 })).toThrow(RangeError);
    expect(() => new Passwords({ memoryCost: 4294967295 })).not.toThrow();
  });

  test('$2x$ (crypt_blowfish bug variant) is not treated as bcrypt', async () => {
    const hash = (await hashPassword('pw', { algorithm: 'bcrypt', cost: 4 })).replace(
      '$2b$',
      '$2x$',
    );

    expect(passwordHashAlgorithm(hash)).toBeNull();
    await expect(verifyPassword('pw', hash)).rejects.toThrow(/not argon2 or bcrypt/);
    const seen: string[] = [];
    const passwords = new Passwords({ ...fast, fallback: (_p, h) => (seen.push(h), false) });

    expect(await passwords.verify('pw', hash)).toBe(false);
    expect(seen).toEqual([hash]);
    expect(passwords.needsRehash(hash)).toBe(true);
  });

  test('a missing hash (OAuth-only user) is false, never an error or a fallback call', async () => {
    let calls = 0;
    const passwords = new Passwords({ ...fast, fallback: () => (calls++, true) });

    expect(await verifyPassword('pw', null)).toBe(false);
    expect(await verifyPassword('pw', undefined)).toBe(false);
    expect(await passwords.verify('pw', null)).toBe(false);
    expect(await passwords.verify('pw', undefined)).toBe(false);
    expect(await passwords.verify('pw', '')).toBe(false);
    expect(calls).toBe(0);
  });
});

describe('passwordHashAlgorithm', () => {
  test('reads the algorithm from the prefix', () => {
    expect(passwordHashAlgorithm('$argon2id$v=19$m=8,t=1,p=1$x$y')).toBe('argon2id');
    expect(passwordHashAlgorithm('$argon2i$v=19$m=8,t=1,p=1$x$y')).toBe('argon2i');
    expect(passwordHashAlgorithm('$argon2d$v=19$m=8,t=1,p=1$x$y')).toBe('argon2d');

    for (const p of ['$2a$', '$2b$', '$2y$'])
      expect(passwordHashAlgorithm(`${p}10$abc`)).toBe('bcrypt');

    expect(passwordHashAlgorithm('a1b2:c3d4')).toBeNull(); // Better Auth scrypt
    expect(passwordHashAlgorithm('$scrypt$ln=16$abc')).toBeNull();
    expect(passwordHashAlgorithm('')).toBeNull();
  });
});

describe('needsRehash', () => {
  test('argon2: differing algorithm, memory, time or parallelism', async () => {
    const config = { algorithm: 'argon2id', memoryCost: 8, timeCost: 1 } as const;
    const hash = await hashPassword('pw', config);

    expect(needsRehash(hash, config)).toBe(false);
    expect(needsRehash(hash, { ...config, memoryCost: 16 })).toBe(true);
    expect(needsRehash(hash, { ...config, timeCost: 2 })).toBe(true);
    expect(needsRehash(hash, { ...config, algorithm: 'argon2i' })).toBe(true);
    expect(needsRehash(hash)).toBe(true); // Bun defaults: m=65536,t=2
    expect(needsRehash(hash.replace(',p=1$', ',p=4$'), config)).toBe(true);
    expect(needsRehash(hash.replace('$v=19$', '$v=16$'), config)).toBe(true);
  });

  test('bcrypt: differing cost, or switching algorithm either way', async () => {
    const bcrypt = await hashPassword('pw', { algorithm: 'bcrypt', cost: 4 });

    expect(needsRehash(bcrypt, { algorithm: 'bcrypt', cost: 4 })).toBe(false);
    expect(needsRehash(bcrypt, { algorithm: 'bcrypt', cost: 5 })).toBe(true);
    expect(needsRehash(bcrypt.replace('$2b$', '$2y$'), { algorithm: 'bcrypt', cost: 4 })).toBe(
      false,
    );
    expect(needsRehash(bcrypt)).toBe(true); // → argon2id
    const argon = await hashPassword('pw', fast);

    expect(needsRehash(argon, { algorithm: 'bcrypt', cost: 4 })).toBe(true);
    expect(
      needsRehash(await hashPassword('pw', { algorithm: 'bcrypt' }), { algorithm: 'bcrypt' }),
    ).toBe(false); // default cost 10
  });

  test('anything not made by Bun.password needs a rehash', () => {
    expect(needsRehash('a1b2:c3d4')).toBe(true);
    expect(needsRehash('')).toBe(true);
    expect(needsRehash('$argon2id$garbage')).toBe(true);
  });
});

describe('Passwords', () => {
  test('rejects invalid parameters when constructed, not at first login', () => {
    expect(() => new Passwords({ memoryCost: 4 })).toThrow(RangeError);
    expect(() => new Passwords({ timeCost: 0 })).toThrow(RangeError);
    expect(() => new Passwords({ timeCost: 1.5 })).toThrow(RangeError);
    expect(() => new Passwords({ algorithm: 'bcrypt', cost: 3 })).toThrow(RangeError);
    expect(() => new Passwords({ algorithm: 'bcrypt', cost: 32 })).toThrow(RangeError);
  });

  test('verifyAndRehash upgrades an outdated hash on login', async () => {
    const old = await new Passwords({ algorithm: 'bcrypt', cost: 4 }).hash('pw');
    const passwords = new Passwords(fast);

    expect(await passwords.verifyAndRehash('wrong', old)).toEqual({ valid: false, rehash: null });

    const result = await passwords.verifyAndRehash('pw', old);

    expect(result.valid).toBe(true);
    expect(result.rehash).toStartWith('$argon2id$v=19$m=8,t=1,p=1$');
    expect(await passwords.verify('pw', result.rehash!)).toBe(true);

    expect(await passwords.verifyAndRehash('pw', result.rehash!)).toEqual({
      valid: true,
      rehash: null,
    });
  });

  test('fallback verifies legacy hashes, which then need a rehash', async () => {
    const seen: [string, string][] = [];
    const passwords = new Passwords({
      ...fast,
      fallback: (password, hash) => {
        seen.push([password, hash]);

        return hash === `legacy:${password}`;
      },
    });

    expect(await passwords.verify('pw', 'legacy:pw')).toBe(true);
    expect(await passwords.verify('nope', 'legacy:pw')).toBe(false);
    expect(seen).toEqual([
      ['pw', 'legacy:pw'],
      ['nope', 'legacy:pw'],
    ]);
    // argon2/bcrypt hashes never reach the fallback.
    await passwords.verify('pw', await passwords.hash('pw'));
    expect(seen).toHaveLength(2);

    const { valid, rehash } = await passwords.verifyAndRehash('pw', 'legacy:pw');

    expect(valid).toBe(true);
    expect(rehash).toStartWith('$argon2id$');
  });

  test('verify runs off the event loop (async, concurrent)', async () => {
    const passwords = new Passwords();
    const hash = await passwords.hash('pw');
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);

    await Promise.all(Array.from({ length: 4 }, () => passwords.verify('pw', hash)));
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });
});

describe('PasswordsModule', () => {
  @Injectable()
  class Accounts {
    readonly passwords = inject(Passwords);
  }

  test('forRoot provides a configured Passwords globally', async () => {
    @Module({ providers: [Accounts], exports: [Accounts] })
    class Feature {}
    @Module({ imports: [PasswordsModule.forRoot({ algorithm: 'bcrypt', cost: 4 }), Feature] })
    class App {}
    const app = await Bunavel.create(App);
    const passwords = app.get(Accounts).passwords;

    expect(passwords).toBe(app.get(Passwords));
    const hash = await passwords.hash('pw');

    expect(hash).toStartWith('$2b$04$');
    expect(await passwords.verify('pw', hash)).toBe(true);
    await app.close();
  });

  test('forRoot() with no options uses argon2id defaults', async () => {
    @Module({ imports: [PasswordsModule.forRoot()], providers: [Accounts] })
    class App {}
    const app = await Bunavel.create(App);

    expect(await app.get(Accounts).passwords.hash('pw')).toStartWith(
      '$argon2id$v=19$m=65536,t=2,p=1$',
    );
    await app.close();
  });

  test('forRootAsync reads options from another provider', async () => {
    class HashConfig {
      readonly cost = 5;
    }
    @Module({ providers: [HashConfig], exports: [HashConfig] })
    class ConfigM {}
    @Module({
      imports: [
        PasswordsModule.forRootAsync({
          imports: [ConfigM],
          inject: [HashConfig],
          useFactory: async (c: HashConfig) => ({ algorithm: 'bcrypt', cost: c.cost }),
        }),
      ],
      providers: [Accounts],
    })
    class App {}
    const app = await Bunavel.create(App);

    expect(await app.get(Accounts).passwords.hash('pw')).toStartWith('$2b$05$');
    await app.close();
  });
});
