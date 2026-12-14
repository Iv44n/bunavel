import { describe, expect, test } from 'bun:test';
import { Encryption, EncryptionError, EncryptionModule, PasswordsModule } from 'bunavel/auth';
import { Test } from 'bunavel/testing';
import { encryptionOptions } from '../src/crypto.config';
import type { UserRow } from '../src/users/interfaces/user.interface';
import { UsersModule } from '../src/users/users.module';
import { UsersService, aad } from '../src/users/users.service';

const OLD = '2026:k5/LbzCRUIyvQ8Ta4faDQPUlFooCsxiXQNB9mYvJQ38=';
const NEW = '2027:quvMff+mCw38KqFXmhNlW2wnrHcsBSzAjqt1W25w4wE=';
const INDEX_SECRET = 'test-index-secret-0123456789-0123456789';

/** The users module with a given keyring (APP_KEYS format, current first). */
async function build(appKeys: string) {
  const module = await Test.createTestingModule({
    imports: [
      PasswordsModule.forRoot(),
      EncryptionModule.forRoot(encryptionOptions({ APP_KEYS: appKeys, INDEX_SECRET })),
      UsersModule,
    ],
  }).compile();

  return { module, users: module.get(UsersService), encryption: module.get(Encryption) };
}

const copyRows = (rows: Map<string, UserRow>, into: UsersService) => {
  for (const row of rows.values()) into.importLegacy({ ...row });
};

const input = { email: 'ada@example.com', password: 'correct horse battery', taxId: '123-45-6789' };

describe('UsersService', () => {
  test('a bcrypt hash from an older system is replaced by argon2id on login', async () => {
    const { module, users, encryption } = await build(OLD);
    const id = crypto.randomUUID();

    users.importLegacy({
      id,
      passwordHash: await Bun.password.hash(input.password, { algorithm: 'bcrypt', cost: 4 }),
      email: encryption.encrypt(input.email, { aad: aad('email', id) }),
      emailIndex: encryption.hash(input.email, { context: 'users.email' }),
      taxId: encryption.encrypt(input.taxId, { aad: aad('taxId', id) }),
    });

    expect(await users.login(input.email, input.password)).toBeDefined();
    expect(users.rows.get(id)!.passwordHash).toStartWith('$argon2id$');
    expect(await users.login('nobody@example.com', input.password)).toBeUndefined();
    await module.close();
  });

  test('rotating keys: new key first, re-encrypt, then the old key can go', async () => {
    const before = await build(OLD);
    const user = await before.users.create(input);

    await before.module.close();

    // The next deploy: 2027 is current, 2026 still decrypts.
    const during = await build(`${NEW},${OLD}`);

    copyRows(before.users.rows, during.users);
    expect(during.users.findOne(user.id)).toEqual(user);
    expect(during.users.reencryptAll()).toBe(1);
    expect(during.users.rows.get(user.id)!.taxId).toStartWith('v1.2027.');
    expect(during.users.reencryptAll()).toBe(0);
    await during.module.close();

    // Once every row is re-encrypted, 2026 is dropped and the rows still read.
    const after = await build(NEW);

    copyRows(during.users.rows, after.users);
    expect(after.users.findOne(user.id)).toEqual(user);
    // The blind index has its own key, so lookups survive the rotation.
    expect(after.users.findByEmail(input.email)).toEqual(user);
    await after.module.close();
  });

  test("a token moved to another row or another column doesn't decrypt there", async () => {
    const { module, users, encryption } = await build(OLD);
    const first = await users.create(input);
    const second = await users.create({ ...input, email: 'bob@example.com' });
    const row = users.rows.get(first.id)!;

    expect(() => encryption.decrypt(row.taxId, { aad: aad('taxId', second.id) })).toThrow(
      EncryptionError,
    );
    // Swapping the email and tax id tokens within one row fails too.
    expect(() => encryption.decrypt(row.taxId, { aad: aad('email', first.id) })).toThrow(
      EncryptionError,
    );
    users.rows.set(first.id, { ...row, email: row.taxId, taxId: row.email });
    expect(() => users.findOne(first.id)).toThrow(EncryptionError);
    await module.close();
  });
});
