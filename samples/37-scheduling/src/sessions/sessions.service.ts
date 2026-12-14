import { Injectable } from 'bunavel';
import type { CreateSession } from './dto/session.dto';
import type { Session } from './interfaces/session.interface';

/** Sessions kept in memory until the cleanup job purges the expired ones. */
@Injectable()
export class SessionsService {
  private readonly sessions = new Map<string, Session>();

  create({ user, ttlSeconds }: CreateSession): Session {
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    const session = { id: crypto.randomUUID(), user, expiresAt };

    this.sessions.set(session.id, session);

    return session;
  }

  findAll(): Session[] {
    return [...this.sessions.values()];
  }

  /** Deletes the sessions that expired by `now`, and returns how many. */
  purgeExpired(now = new Date()): number {
    let purged = 0;

    for (const [id, session] of this.sessions) {
      if (new Date(session.expiresAt) <= now) {
        this.sessions.delete(id);
        purged++;
      }
    }

    return purged;
  }
}
