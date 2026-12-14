import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { Role, User } from './interfaces/user.interface';

export interface UserRecord extends User {
  passwordHash: string;
}

@Injectable()
export class UsersRepository {
  private readonly sql = inject(Sql);

  async create(email: string, passwordHash: string, role: Role): Promise<User> {
    const [user] = await this.sql<User[]>`
      insert into users (email, password_hash, role)
      values (${email}, ${passwordHash}, ${role})
      returning id, email, role`;

    return user!;
  }

  /** Creates the user unless the email is taken; resolves whether it did. */
  async createIfMissing(email: string, passwordHash: string, role: Role): Promise<boolean> {
    const result = await this.sql`
      insert into users (email, password_hash, role)
      values (${email}, ${passwordHash}, ${role})
      on conflict (email) do nothing`;

    return result.count > 0;
  }

  async findByEmail(email: string): Promise<UserRecord | undefined> {
    const [user] = await this.sql<UserRecord[]>`
      select id, email, role, password_hash as "passwordHash" from users where email = ${email}`;

    return user;
  }

  async updatePasswordHash(id: number, passwordHash: string): Promise<void> {
    await this.sql`update users set password_hash = ${passwordHash} where id = ${id}`;
  }
}
