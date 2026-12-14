import { Injectable, type RequestContext } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { hashToken, randomToken } from '../common/tokens';
import type { Db } from '../database/db';
import { sessions, users } from '../database/schema';
import type { AuthUser } from './interfaces/auth-user.interface';

const SESSION_DAYS = 30;

/** Opaque bearer tokens. The client keeps the token; the database keeps only its hash. */
@Injectable()
export class SessionsService {
  @InjectDrizzle() private readonly db!: Db;

  async create(userId: string): Promise<string> {
    const token = randomToken();

    // Housekeeping: the user's expired sessions go when they start a new one.
    await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), lte(sessions.expiresAt, sql`now()`)));
    await this.db.insert(sessions).values({
      tokenHash: hashToken(token),
      userId,
      expiresAt: sql`now() + make_interval(days => ${SESSION_DAYS})`,
    });

    return token;
  }

  /** The user behind `Authorization: Bearer <token>`, or null when the token is missing or expired. */
  async authenticate(ctx: RequestContext): Promise<AuthUser | null> {
    const token = bearerToken(ctx.headers.get('authorization'));

    if (!token) return null;

    const [user] = await this.db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, sql`now()`)));

    return user ?? null;
  }

  async revoke(ctx: RequestContext): Promise<void> {
    const token = bearerToken(ctx.headers.get('authorization'));

    if (token) await this.db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }
}

function bearerToken(header: string | null): string | null {
  const match = header?.match(/^Bearer ([\w-]{20,100})$/);

  return match?.[1] ?? null;
}
