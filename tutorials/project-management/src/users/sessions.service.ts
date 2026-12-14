import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { AuthUser } from './interfaces/auth-user.interface';
import { SessionSignals } from './session-signals.service';

const SESSION_DAYS = 30;

/**
 * Opaque bearer tokens. The client keeps the token; the database keeps only its SHA-256, so a
 * leaked table can't be replayed. Revoking a session is deleting its row.
 */
@Injectable()
export class SessionsService {
  private readonly sql = inject(Sql);
  private readonly signals = inject(SessionSignals);

  async create(userId: number): Promise<string> {
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');

    // Sweep this user's expired sessions while we're here, so the table doesn't only grow.
    await this.sql`delete from sessions where user_id = ${userId} and expires_at <= now()`;
    await this.sql`
      insert into sessions (token_hash, user_id, expires_at)
      values (${sessionHash(token)}, ${userId}, now() + make_interval(days => ${SESSION_DAYS}))`;

    return token;
  }

  /** The user behind a token, if the session exists and hasn't expired. */
  async findUser(token: string): Promise<AuthUser | undefined> {
    const [user] = await this.sql<AuthUser[]>`
      select u.id, u.name, u.email
      from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${sessionHash(token)} and s.expires_at > now()`;

    return user;
  }

  /** Deletes the session and ends the event streams it opened on this instance. */
  async revoke(token: string): Promise<void> {
    await this.sql`delete from sessions where token_hash = ${sessionHash(token)}`;
    this.signals.revoke(sessionHash(token));
  }
}

/** What identifies a session server-side: the SHA-256 of its token. */
export function sessionHash(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}
