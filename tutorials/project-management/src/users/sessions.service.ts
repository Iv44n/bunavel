import { Injectable, inject } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { sessions, users } from '../database/schema';
import type { AuthUser } from './interfaces/auth-user.interface';
import { SessionSignals } from './session-signals.service';

const SESSION_DAYS = 30;

/**
 * Opaque bearer tokens. The client keeps the token; the database keeps only its SHA-256, so a
 * leaked table can't be replayed. Revoking a session is deleting its row.
 */
@Injectable()
export class SessionsService {
  @InjectDrizzle() private readonly db!: Db;
  private readonly signals = inject(SessionSignals);

  async create(userId: number): Promise<string> {
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

    // Sweep this user's expired sessions while we're here, so the table doesn't only grow.
    await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), lte(sessions.expiresAt, sql`now()`)));
    await this.db.insert(sessions).values({
      tokenHash: sessionHash(token),
      userId,
      expiresAt: sql`now() + make_interval(days => ${SESSION_DAYS})`,
    });

    return token;
  }

  /** The user behind a token, if the session exists and hasn't expired. */
  async findUser(token: string): Promise<AuthUser | undefined> {
    const [user] = await this.db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sessionHash(token)), gt(sessions.expiresAt, sql`now()`)));

    return user;
  }

  /** Deletes the session and ends the event streams it opened on this instance. */
  async revoke(token: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, sessionHash(token)));
    this.signals.revoke(sessionHash(token));
  }
}

/** What identifies a session server-side: the SHA-256 of its token. */
export function sessionHash(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}
