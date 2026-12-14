import { ConflictException, Injectable, inject } from 'bunavel';
import { Passwords } from 'bunavel/auth';
import { defineLoader } from 'bunavel/graphql';
import type { AuthUser } from './interfaces/auth-user.interface';
import { User } from './models/user.model';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersService {
  private readonly users = inject(UsersRepository);
  private readonly passwords = inject(Passwords);
  // Checked when the email is unknown, so a miss takes as long as a wrong password.
  private dummyHash?: Promise<string>;

  /** Every `load(id)` made while resolving one level of a query, in one SQL query. */
  readonly byId = defineLoader(async (ids: readonly string[]) => {
    const rows = await this.users.findByIds(ids.map(Number));
    const found = new Map(rows.map((row) => [String(row.id), toUser(row)]));

    return ids.map((id) => found.get(id) ?? new Error(`User ${id} not found`));
  });

  async register(email: string, name: string, password: string): Promise<AuthUser> {
    const user = await this.users.create(email, name, await this.passwords.hash(password));

    if (!user) throw new ConflictException('That email is already registered');

    return user;
  }

  /** The user with this email and password, or undefined. */
  async verify(email: string, password: string): Promise<AuthUser | undefined> {
    const row = await this.users.findByEmail(email);

    if (!row) {
      await this.passwords.verify(password, await this.dummy());

      return undefined;
    }

    if (!(await this.passwords.verify(password, row.passwordHash))) return undefined;

    return { id: row.id, name: row.name, email: row.email };
  }

  private dummy(): Promise<string> {
    return (this.dummyHash ??= this.passwords.hash(crypto.randomUUID()));
  }
}

export function toUser(user: AuthUser): User {
  return { id: String(user.id), name: user.name };
}
