import { Injectable, inject, type RequestContext } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { hashToken, randomToken } from '../common/tokens';
import type { AuthUser } from './interfaces/auth-user.interface';

const SESSION_DAYS = 30;

/** Opaque bearer tokens. The client keeps the token; the database keeps only its hash. */
@Injectable()
export class SessionsService {
  private readonly sql = inject(Sql);

  async create(userId: string): Promise<string> {
    const token = randomToken();

    // Housekeeping: the user's expired sessions go when they start a new one.
    await this.sql`delete from sessions where user_id = ${userId} and expires_at <= now()`;
    await this.sql`
      insert into sessions (token_hash, user_id, expires_at)
      values (${hashToken(token)}, ${userId}, now() + make_interval(days => ${SESSION_DAYS}))`;

    return token;
  }

  /** The user behind `Authorization: Bearer <token>`, or null when the token is missing or expired. */
  async authenticate(ctx: RequestContext): Promise<AuthUser | null> {
    const token = bearerToken(ctx.headers.get('authorization'));

    if (!token) return null;

    const [user] = await this.sql<AuthUser[]>`
      select u.id, u.email, u.name
      from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${hashToken(token)} and s.expires_at > now()`;

    return user ?? null;
  }

  async revoke(ctx: RequestContext): Promise<void> {
    const token = bearerToken(ctx.headers.get('authorization'));

    if (token) await this.sql`delete from sessions where token_hash = ${hashToken(token)}`;
  }
}

function bearerToken(header: string | null): string | null {
  const match = header?.match(/^Bearer ([\w-]{20,100})$/);

  return match?.[1] ?? null;
}
