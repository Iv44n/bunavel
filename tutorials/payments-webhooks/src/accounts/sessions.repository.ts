import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { User } from './interfaces/user.interface';

/** Sessions are stored by the SHA-256 of their token, so a leaked table holds no usable token. */
@Injectable()
export class SessionsRepository {
  private readonly sql = inject(Sql);

  /** Stores a new session, and deletes the expired ones so the table doesn't grow forever. */
  async create(tokenHash: string, userId: number, expiresAt: Date): Promise<void> {
    await this.sql`delete from sessions where expires_at <= now()`;
    await this.sql`
      insert into sessions (token_hash, user_id, expires_at)
      values (${tokenHash}, ${userId}, ${expiresAt})`;
  }

  async findUser(tokenHash: string): Promise<User | undefined> {
    const [user] = await this.sql<User[]>`
      select u.id, u.email, u.role
      from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${tokenHash} and s.expires_at > now()`;

    return user;
  }

  async delete(tokenHash: string): Promise<void> {
    await this.sql`delete from sessions where token_hash = ${tokenHash}`;
  }
}
