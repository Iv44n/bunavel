import { ConflictException, Injectable, inject } from 'bunavel';
import { Passwords } from 'bunavel/auth';
import { Sql } from 'bunavel/sql';
import type { AuthUser } from './interfaces/auth-user.interface';

@Injectable()
export class UsersService {
  private readonly sql = inject(Sql);
  private readonly passwords = inject(Passwords);
  // Checked when the email is unknown, so a miss takes as long as a wrong password.
  private dummyHash?: Promise<string>;

  async register(email: string, name: string, password: string): Promise<AuthUser> {
    const passwordHash = await this.passwords.hash(password);
    const [user] = await this.sql<AuthUser[]>`
      insert into users (email, name, password_hash) values (${email}, ${name}, ${passwordHash})
      on conflict (email) do nothing
      returning id, name, email`;

    if (!user) throw new ConflictException('That email is already registered');

    return user;
  }

  /** The user with this email and password, or undefined. */
  async verify(email: string, password: string): Promise<AuthUser | undefined> {
    const [row] = await this.sql<Array<AuthUser & { passwordHash: string }>>`
      select id, name, email, password_hash as "passwordHash" from users where email = ${email}`;

    if (!row) {
      await this.passwords.verify(password, await this.dummy());

      return undefined;
    }

    if (!(await this.passwords.verify(password, row.passwordHash))) return undefined;

    return { id: row.id, name: row.name, email: row.email };
  }

  async findByEmail(email: string): Promise<AuthUser | undefined> {
    const [user] = await this.sql<AuthUser[]>`
      select id, name, email from users where email = ${email}`;

    return user;
  }

  private dummy(): Promise<string> {
    return (this.dummyHash ??= this.passwords.hash(crypto.randomUUID()));
  }
}
