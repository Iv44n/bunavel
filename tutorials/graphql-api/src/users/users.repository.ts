import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { AuthUser } from './interfaces/auth-user.interface';

type UserRow = AuthUser & { passwordHash: string };

@Injectable()
export class UsersRepository {
  private readonly sql = inject(Sql);

  /** Inserts the user, or returns undefined when the email is taken. */
  async create(email: string, name: string, passwordHash: string): Promise<AuthUser | undefined> {
    const [user] = await this.sql<AuthUser[]>`
      insert into users (email, name, password_hash)
      values (${email}, ${name}, ${passwordHash})
      on conflict (email) do nothing
      returning id, name, email`;

    return user;
  }

  async findByEmail(email: string): Promise<UserRow | undefined> {
    const [user] = await this.sql<UserRow[]>`
      select id, name, email, password_hash as "passwordHash" from users where email = ${email}`;

    return user;
  }

  findByIds(ids: readonly number[]): Promise<AuthUser[]> {
    return this.sql<AuthUser[]>`
      select id, name, email from users where id = any(${this.sql.array([...ids], 'INT')})`;
  }
}
