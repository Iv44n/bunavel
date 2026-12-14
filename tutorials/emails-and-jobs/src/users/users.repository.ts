import { Injectable, inject } from 'bunavel';
import { DatabaseService } from '../database/database.service';
import type { SignUp } from './dto/user.dto';
import type { User } from './interfaces/user.interface';

interface UserRow {
  id: number;
  name: string;
  email: string;
  digest: number;
  created_at: string;
}

const toUser = (row: UserRow): User => ({
  id: row.id,
  name: row.name,
  email: row.email,
  digest: row.digest === 1,
  createdAt: row.created_at,
});

/** Users in SQLite. Timestamps are ISO strings in UTC, so they compare as text. */
@Injectable()
export class UsersRepository {
  private readonly db = inject(DatabaseService).db;

  /**
   * Inserts a user, or returns null when the email is taken. One statement against the unique
   * index, so two sign-ups with the same email at once can't both succeed.
   */
  create(input: SignUp, now = new Date()): User | null {
    const row = this.db
      .query<UserRow, Record<string, string>>(
        `INSERT INTO users (name, email, created_at) VALUES ($name, $email, $createdAt)
         ON CONFLICT (email) DO NOTHING
         RETURNING *`,
      )
      .get({ name: input.name, email: input.email, createdAt: now.toISOString() });

    return row ? toUser(row) : null;
  }

  findById(id: number): User | null {
    const row = this.db.query<UserRow, [number]>('SELECT * FROM users WHERE id = ?').get(id);

    return row ? toUser(row) : null;
  }

  /** Turns the digest off; false when there is no such user. */
  unsubscribe(id: number): boolean {
    return this.db.query('UPDATE users SET digest = 0 WHERE id = ?').run(id).changes === 1;
  }

  /**
   * One page of the ids of users who get the digest and had signed up before `until`: those after
   * `afterId`, in id order. Paging by id (not OFFSET) stays fast however far in, and a user who
   * signs up meanwhile can't shift the pages.
   */
  subscriberIds(until: string, afterId: number, limit: number): number[] {
    return this.db
      .query<{ id: number }, [string, number, number]>(
        'SELECT id FROM users WHERE digest = 1 AND created_at < ? AND id > ? ORDER BY id LIMIT ?',
      )
      .all(until, afterId, limit)
      .map((row) => row.id);
  }

  /** The names of the first `limit` users who signed up in [since, until). */
  namesJoined(since: string, until: string, limit: number): string[] {
    return this.db
      .query<{ name: string }, [string, string, number]>(
        'SELECT name FROM users WHERE created_at >= ? AND created_at < ? ORDER BY created_at, id LIMIT ?',
      )
      .all(since, until, limit)
      .map((row) => row.name);
  }

  /** How many users signed up in [since, until); since '' counts from the start. */
  countJoined(since: string, until: string): number {
    const row = this.db
      .query<{ n: number }, [string, string]>(
        'SELECT count(*) AS n FROM users WHERE created_at >= ? AND created_at < ?',
      )
      .get(since, until);

    return row?.n ?? 0;
  }

  /** Removes a user; used to undo a sign-up whose welcome email couldn't be queued. */
  delete(id: number): void {
    this.db.query('DELETE FROM users WHERE id = ?').run(id);
  }
}
