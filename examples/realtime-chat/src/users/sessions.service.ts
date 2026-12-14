import { Injectable, inject } from 'bunavel';
import { Redis, RedisPubSub } from 'bunavel/redis';
import { RedisKeys } from '../redis/redis-keys';
import type { ChatUser } from './interfaces/chat-user.interface';
import { UsersService } from './users.service';
import { randomToken, sha256 } from './utils/tokens';

const SESSION_SECONDS = 30 * 24 * 60 * 60;
const TICKET_SECONDS = 30;

/** A live session: its user, and the SHA-256 of its token, which identifies it server-side. */
export interface Session {
  user: ChatUser;
  hash: string;
}

/**
 * Two kinds of credentials, both random and stored only as Redis keys that expire:
 *
 * - a session token, for HTTP (`Authorization: Bearer`), kept by its SHA-256 for 30 days;
 * - a connection ticket, good for one WebSocket handshake within 30 seconds, and only while
 *   the session it was taken from is live. Browsers can't set headers on a handshake, and a
 *   ticket in the URL is harmless once it has been used.
 */
@Injectable()
export class SessionsService {
  private readonly redis = inject(Redis);
  private readonly pubsub = inject(RedisPubSub);
  private readonly keys = inject(RedisKeys);
  private readonly users = inject(UsersService);

  async create(userId: string): Promise<string> {
    const token = randomToken();

    await this.redis.set(this.keys.session(sha256(token)), userId, 'EX', SESSION_SECONDS);

    return token;
  }

  findByToken(token: string): Promise<Session | undefined> {
    return this.findByHash(sha256(token));
  }

  async findByHash(hash: string): Promise<Session | undefined> {
    const userId = await this.redis.get(this.keys.session(hash));
    const user = userId ? await this.users.findById(userId) : undefined;

    return user ? { user, hash } : undefined;
  }

  async isLive(hash: string): Promise<boolean> {
    return (await this.redis.exists(this.keys.session(hash))) === true;
  }

  /**
   * Deletes the session and tells every instance, so they close the sockets it opened. Its
   * unused tickets die with it: redeeming one checks the session.
   */
  async revoke(token: string): Promise<void> {
    const hash = sha256(token);

    await this.redis.del(this.keys.session(hash));
    await this.pubsub.publish(this.keys.revocations(), hash);
  }

  async issueTicket(session: Session): Promise<string> {
    const ticket = randomToken();

    await this.redis.set(this.keys.ticket(sha256(ticket)), session.hash, 'EX', TICKET_SECONDS);

    return ticket;
  }

  /** The ticket's session. GETDEL reads and deletes in one step, so a ticket works once. */
  async redeemTicket(ticket: string): Promise<Session | undefined> {
    const hash = await this.redis.getdel(this.keys.ticket(sha256(ticket)));

    return hash ? this.findByHash(hash) : undefined;
  }
}
