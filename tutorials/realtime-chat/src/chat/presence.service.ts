import { Injectable, inject, type BeforeApplicationShutdown } from 'bunavel';
import { Redis } from 'bunavel/redis';
import { Interval } from 'bunavel/schedule';
import { RedisKeys } from '../redis/redis-keys';
import type { ChatUser } from '../users/interfaces/chat-user.interface';

/** How long a presence entry lives without a refresh. */
export const PRESENCE_TTL_MS = 60_000;
const REFRESH_MS = 20_000;

interface Connection {
  user: ChatUser;
  rooms: Set<string>;
}

/**
 * Who is online in each room, shared by every instance through Redis. Each room has a sorted
 * set with one member per connection (a user with two tabs, or on two instances, has two) and
 * expiry times as scores. This instance refreshes its own connections' entries every 20
 * seconds, so the connections of an instance that crashed drop out within a minute.
 */
@Injectable()
export class PresenceService implements BeforeApplicationShutdown {
  private readonly redis = inject(Redis);
  private readonly keys = inject(RedisKeys);
  // Tells this instance's connections apart from other instances' in the shared sets.
  private readonly instanceId = crypto.randomUUID();
  private readonly connections = new Map<string, Connection>();
  private readonly leaving = new Map<string, Promise<string[]>>();

  /** Adds the connection; returns whether its user just came online in the room. */
  async join(clientId: string, user: ChatUser, room: string): Promise<boolean> {
    const wasOnline = await this.isOnline(room, user.id);
    const connection = this.connections.get(clientId) ?? { user, rooms: new Set() };

    connection.rooms.add(room);
    this.connections.set(clientId, connection);
    await this.mark(room, this.member(clientId, user), Date.now() + PRESENCE_TTL_MS);

    return !wasOnline;
  }

  /** Removes the connection; returns whether its user has no connection left in the room. */
  async leave(clientId: string, room: string): Promise<boolean> {
    const connection = this.connections.get(clientId);

    if (!connection?.rooms.delete(room)) return false;

    await this.redis.zrem(this.keys.presence(room), this.member(clientId, connection.user));

    return !(await this.isOnline(room, connection.user.id));
  }

  /** Leaves every room of a closed connection; returns the rooms its user went offline in. */
  disconnect(clientId: string): Promise<string[]> {
    // Kept until done, so shutdown can wait for it (see beforeApplicationShutdown).
    let leaving = this.leaving.get(clientId);

    if (!leaving) {
      leaving = this.leaveAll(clientId).finally(() => this.leaving.delete(clientId));
      this.leaving.set(clientId, leaving);
    }

    return leaving;
  }

  /** How many rooms the connection is in. */
  roomCount(clientId: string): number {
    return this.connections.get(clientId)?.rooms.size ?? 0;
  }

  /** Everyone online in the room, on any instance, once each. */
  async online(room: string): Promise<ChatUser[]> {
    const key = this.keys.presence(room);
    const now = Date.now();

    await this.redis.zremrangebyscore(key, '-inf', now);

    const users = new Map<string, ChatUser>();

    for (const value of await this.redis.zrangebyscore(key, now, '+inf')) {
      const { id, name } = JSON.parse(value) as ChatUser;

      users.set(id, { id, name });
    }

    return [...users.values()];
  }

  @Interval(REFRESH_MS)
  async refresh(): Promise<void> {
    const expires = Date.now() + PRESENCE_TTL_MS;

    for (const [clientId, { user, rooms }] of this.connections) {
      for (const room of rooms) await this.mark(room, this.member(clientId, user), expires);
    }
  }

  /**
   * Shutting down: takes this instance's connections out of presence while Redis is still
   * open, including disconnects already under way. The server closes the sockets afterwards,
   * and their `disconnect()` then finds nothing left to do.
   */
  async beforeApplicationShutdown(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((clientId) => this.disconnect(clientId)));
  }

  private async isOnline(room: string, userId: string): Promise<boolean> {
    return (await this.online(room)).some((user) => user.id === userId);
  }

  private async mark(room: string, member: string, expires: number): Promise<void> {
    const key = this.keys.presence(room);

    await this.redis.zadd(key, expires, member);
    // An abandoned room's set disappears on its own.
    await this.redis.pexpire(key, PRESENCE_TTL_MS * 2);
  }

  private async leaveAll(clientId: string): Promise<string[]> {
    const rooms = [...(this.connections.get(clientId)?.rooms ?? [])];
    const offline: string[] = [];

    for (const room of rooms) if (await this.leave(clientId, room)) offline.push(room);

    this.connections.delete(clientId);

    return offline;
  }

  /** One member per connection, built the same way every time. */
  private member(clientId: string, user: ChatUser): string {
    return JSON.stringify({ id: user.id, name: user.name, conn: `${this.instanceId}:${clientId}` });
  }
}
