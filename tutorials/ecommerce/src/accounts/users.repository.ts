import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { eq } from 'drizzle-orm';
import type { Db } from '../database/db';
import { users } from '../database/schema';
import type { Role, User } from './interfaces/user.interface';

export interface UserRecord extends User {
  passwordHash: string;
}

/** The columns a `User` is made of. */
const user = { id: users.id, email: users.email, role: users.role };

@Injectable()
export class UsersRepository {
  @InjectDrizzle() private readonly db!: Db;

  /** Creates the user; resolves undefined when the email is taken. */
  async create(email: string, passwordHash: string, role: Role): Promise<User | undefined> {
    const [created] = await this.db
      .insert(users)
      .values({ email, passwordHash, role })
      .onConflictDoNothing({ target: users.email })
      .returning(user);

    return created;
  }

  async findByEmail(email: string): Promise<UserRecord | undefined> {
    const [found] = await this.db
      .select({ ...user, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, email));

    return found;
  }

  async updatePasswordHash(id: number, passwordHash: string): Promise<void> {
    await this.db.update(users).set({ passwordHash }).where(eq(users.id, id));
  }
}
