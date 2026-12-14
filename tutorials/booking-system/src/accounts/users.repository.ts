import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { users } from '../database/schema';
import type { Role, User } from './interfaces/user.interface';

export interface UserRecord extends User {
  passwordHash: string;
}

const publicColumns = { id: users.id, email: users.email, role: users.role };

@Injectable()
export class UsersRepository {
  @InjectDrizzle() private readonly db!: Db;

  /**
   * Creates the user unless the email is taken; resolves undefined when it is. `on conflict do
   * nothing` reports that without a failed statement, which would abort the transaction.
   */
  async create(email: string, passwordHash: string, role: Role): Promise<User | undefined> {
    const [user] = await this.db
      .insert(users)
      .values({ email, passwordHash, role })
      .onConflictDoNothing({ target: users.email })
      .returning(publicColumns);

    return user;
  }

  async findByEmail(email: string): Promise<UserRecord | undefined> {
    const [user] = await this.db
      .select({ ...publicColumns, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, email));

    return user;
  }

  async updatePasswordHash(id: number, passwordHash: string): Promise<void> {
    await this.db.update(users).set({ passwordHash }).where(eq(users.id, id));
  }
}
