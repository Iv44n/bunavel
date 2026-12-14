import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { sessions, users } from '../database/schema';
import type { User } from './interfaces/user.interface';

/** Sessions are stored by the SHA-256 of their token, so a leaked table holds no usable token. */
@Injectable()
export class SessionsRepository {
  @InjectDrizzle() private readonly db!: Db;

  /** Stores a new session, and deletes the expired ones so the table doesn't grow forever. */
  async create(tokenHash: string, userId: number, expiresAt: Date): Promise<void> {
    await this.db.delete(sessions).where(lte(sessions.expiresAt, sql`now()`));
    await this.db.insert(sessions).values({ tokenHash, userId, expiresAt });
  }

  async findUser(tokenHash: string): Promise<User | undefined> {
    const [user] = await this.db
      .select({ id: users.id, email: users.email, role: users.role })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, sql`now()`)));

    return user;
  }

  async delete(tokenHash: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
  }
}
