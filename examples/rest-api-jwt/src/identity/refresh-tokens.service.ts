import { Injectable, inject } from 'bunavel';
import { Cron } from 'bunavel/schedule';
import { Sql } from 'bunavel/sql';
import { AppConfig } from '../config/app.config';
import type { RefreshGrant } from './interfaces/refresh-grant.interface';

/** Only a SHA-256 hash is stored: a database leak doesn't hand out working refresh tokens. */
const hash = (token: string) => new Bun.CryptoHasher('sha256').update(token).digest('hex');

const newToken = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

/**
 * Refresh tokens, grouped in sessions: one per sign-in. Each refresh consumes the token and
 * hands out the next one of the same session. Presenting a consumed token again means it was
 * copied, so every session of that user is revoked.
 */
@Injectable()
export class RefreshTokensService {
  private readonly sql = inject(Sql);
  private readonly config = inject(AppConfig);

  /** A new session for a user who just proved who they are, and its first token. */
  async start(userId: string): Promise<{ token: string; grant: RefreshGrant }> {
    const [session] = await this.sql<RefreshGrant[]>`
      insert into refresh_sessions (user_id, expires_at)
      values (${userId}, now() + make_interval(secs => ${this.config.SESSION_MAX_AGE}))
      returning id as "sessionId", user_id as "userId", authenticated_at as "authTime"`;

    return { token: await this.issue(session!.sessionId), grant: session! };
  }

  /** Consumes a refresh token and returns the next one, or null when it can't be used. */
  async rotate(token: string): Promise<{ token: string; grant: RefreshGrant } | null> {
    const next = newToken();
    // One statement marks the token used and inserts the next one. Of two requests racing with
    // the same token, the second waits for the first to commit, then finds it used.
    const [grant] = await this.sql<RefreshGrant[]>`
      with used as (
        update refresh_tokens t set used_at = now()
        from refresh_sessions s
        where t.token_hash = ${hash(token)} and t.used_at is null and t.expires_at > now()
          and s.id = t.session_id and s.expires_at > now()
        returning s.id, s.user_id, s.authenticated_at, s.expires_at
      ), issued as (
        insert into refresh_tokens (token_hash, session_id, expires_at)
        select ${hash(next)}, id,
          least(now() + make_interval(secs => ${this.config.REFRESH_TOKEN_TTL}), expires_at)
        from used
        returning session_id
      )
      select used.id as "sessionId", used.user_id as "userId", used.authenticated_at as "authTime"
      from used join issued on issued.session_id = used.id`;

    if (grant) return { token: next, grant };

    await this.revokeAllIfReused(token);

    return null;
  }

  /** Whether a session (an access token's `sid`) is still signed in. */
  async isActive(sessionId: string): Promise<boolean> {
    const [row] = await this.sql`
      select 1 from refresh_sessions where id = ${sessionId} and expires_at > now()`;

    return row !== undefined;
  }

  /**
   * Hourly: drop ended sessions (their tokens go with them) and expired tokens. Used tokens stay
   * until they expire, so a replay is still recognised as one until then.
   */
  @Cron('0 * * * *', { name: 'refresh-tokens-cleanup' })
  async removeExpired(): Promise<void> {
    await this.sql`delete from refresh_sessions where expires_at <= now()`;
    await this.sql`delete from refresh_tokens where expires_at <= now()`;
  }

  /** Ends the session a refresh token belongs to (sign-out). */
  async revoke(token: string): Promise<void> {
    await this.sql`
      delete from refresh_sessions
      where id = (select session_id from refresh_tokens where token_hash = ${hash(token)})`;
  }

  /** Ends every session of a user but one: after a change to how they sign in. */
  async revokeOthers(userId: string, keepSessionId: string): Promise<void> {
    await this.sql`
      delete from refresh_sessions where user_id = ${userId} and id <> ${keepSessionId}`;
  }

  private async issue(sessionId: string): Promise<string> {
    const token = newToken();

    // A token expires when unused for REFRESH_TOKEN_TTL, and never outlives its session.
    await this.sql`
      insert into refresh_tokens (token_hash, session_id, expires_at)
      select ${hash(token)}, id,
        least(now() + make_interval(secs => ${this.config.REFRESH_TOKEN_TTL}), expires_at)
      from refresh_sessions where id = ${sessionId}`;

    return token;
  }

  private async revokeAllIfReused(token: string): Promise<void> {
    await this.sql`
      delete from refresh_sessions where user_id = (
        select s.user_id from refresh_tokens t join refresh_sessions s on s.id = t.session_id
        where t.token_hash = ${hash(token)} and t.used_at is not null)`;
  }
}
