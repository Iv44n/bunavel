import { ConflictException, inject } from 'bunavel';
import { Encryption, Passwords } from 'bunavel/auth';
import type { CreateUser } from './dto/user.dto';
import type { UserRow, UserView } from './interfaces/user.interface';

const normalize = (email: string) => email.trim().toLowerCase();

/**
 * The additional data a column's tokens are bound to: the column and the row. A token copied
 * onto another row, or into another column of the same row, fails to decrypt there.
 */
export const aad = (column: 'email' | 'taxId', id: string) => `users.${column}:${id}`;

export class UsersService {
  private readonly passwords = inject(Passwords);
  private readonly encryption = inject(Encryption);
  /** Stands in for a table; rows hold only hashes, indexes and tokens. */
  readonly rows = new Map<string, UserRow>();
  /** Verified against when the email is unknown, so both cases take as long. */
  private readonly dummyHash = this.passwords.hash('not-a-real-password');

  async create(input: CreateUser): Promise<UserView> {
    const emailIndex = this.indexOf(input.email);

    if (this.findByIndex(emailIndex)) throw new ConflictException('Email already registered');

    const id = crypto.randomUUID();

    this.rows.set(id, {
      id,
      passwordHash: await this.passwords.hash(input.password),
      email: this.encryption.encrypt(normalize(input.email), { aad: aad('email', id) }),
      emailIndex,
      taxId: this.encryption.encrypt(input.taxId, { aad: aad('taxId', id) }),
    });

    return this.view(this.rows.get(id)!);
  }

  /** A row added the way an older system stored it, such as with a bcrypt hash. */
  importLegacy(row: UserRow): void {
    this.rows.set(row.id, row);
  }

  findOne(id: string): UserView | undefined {
    const row = this.rows.get(id);

    return row && this.view(row);
  }

  findByEmail(email: string): UserView | undefined {
    const row = this.findByIndex(this.indexOf(email));

    return row && this.view(row);
  }

  /**
   * Checks a password. When it matches a hash made with older settings (bcrypt, lower cost),
   * the row gets a fresh argon2id hash.
   */
  async login(email: string, password: string): Promise<UserView | undefined> {
    const row = this.findByIndex(this.indexOf(email));
    const hash = row?.passwordHash ?? (await this.dummyHash);
    const { valid, rehash } = await this.passwords.verifyAndRehash(password, hash);

    if (!row || !valid) return undefined;

    if (rehash) row.passwordHash = rehash;

    return this.view(row);
  }

  /** After a new key is put first: moves every token still under an older key onto it. */
  reencryptAll(): number {
    let moved = 0;

    for (const row of this.rows.values()) {
      if (!this.encryption.needsReencrypt(row.email) && !this.encryption.needsReencrypt(row.taxId))
        continue;

      row.email = this.encryption.reencrypt(row.email, { aad: aad('email', row.id) });
      row.taxId = this.encryption.reencrypt(row.taxId, { aad: aad('taxId', row.id) });
      moved++;
    }

    return moved;
  }

  private indexOf(email: string): string {
    return this.encryption.hash(normalize(email), { context: 'users.email' });
  }

  private findByIndex(emailIndex: string): UserRow | undefined {
    for (const row of this.rows.values()) if (row.emailIndex === emailIndex) return row;

    return undefined;
  }

  private view(row: UserRow): UserView {
    const taxId = this.encryption.decrypt(row.taxId, { aad: aad('taxId', row.id) });

    return {
      id: row.id,
      email: this.encryption.decrypt(row.email, { aad: aad('email', row.id) }),
      taxId: `***-**-${taxId.slice(-4)}`,
    };
  }
}
