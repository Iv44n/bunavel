import { Injectable, inject, type OnModuleDestroy, type OnModuleInit } from 'bunavel';
import { RedisPubSub } from 'bunavel/redis';
import { Interval } from 'bunavel/schedule';
import type { WsClient } from 'bunavel/ws';
import { RedisKeys } from '../redis/redis-keys';
import { SessionsService } from '../users/sessions.service';
import { SIGNED_OUT_CLOSE_CODE } from './chat.constants';

/**
 * This instance's connections, by the session that opened them. When any instance signs a
 * session out, it publishes the session on a Redis channel, and every instance closes the
 * sockets that session opened. A sweep every 20 seconds closes those whose session ended
 * another way (it expired, or this instance missed the message), so even a socket that only
 * listens can't outlive its session.
 */
@Injectable()
export class ConnectionsService implements OnModuleInit, OnModuleDestroy {
  private readonly pubsub = inject(RedisPubSub);
  private readonly keys = inject(RedisKeys);
  private readonly sessions = inject(SessionsService);
  private readonly bySession = new Map<string, Set<WsClient>>();
  private unsubscribe?: () => Promise<void>;

  async onModuleInit() {
    this.unsubscribe = await this.pubsub.subscribe(this.keys.revocations(), (hash) =>
      this.closeSession(hash),
    );
  }

  async onModuleDestroy() {
    await this.unsubscribe?.();
  }

  add(sessionHash: string, client: WsClient): void {
    const clients = this.bySession.get(sessionHash) ?? new Set();

    clients.add(client);
    this.bySession.set(sessionHash, clients);
  }

  remove(sessionHash: string, client: WsClient): void {
    const clients = this.bySession.get(sessionHash);

    clients?.delete(client);

    if (clients?.size === 0) this.bySession.delete(sessionHash);
  }

  @Interval(20_000)
  async sweep(): Promise<void> {
    for (const sessionHash of this.bySession.keys()) {
      if (!(await this.sessions.isLive(sessionHash))) this.closeSession(sessionHash);
    }
  }

  closeSession(sessionHash: string): void {
    for (const client of this.bySession.get(sessionHash) ?? []) {
      client.close(SIGNED_OUT_CLOSE_CODE, 'Signed out');
    }
  }
}
