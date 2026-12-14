import { Injectable, inject } from 'bunavel';
import { Redis } from 'bunavel/redis';
import { RedisKeys } from '../redis/redis-keys';
import type { ChatUser } from '../users/interfaces/chat-user.interface';
import type { ChatMessage } from './interfaces/chat-message.interface';

/** Roughly how many messages a room keeps; Redis trims older ones as it appends. */
export const HISTORY_SIZE = 500;
/** A room nobody wrote in for this long is deleted. */
const ROOM_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * Each room's messages in a Redis stream. XADD appends and trims in one atomic command, and
 * gives every message an id that increases (`<ms>-<seq>`), which history pages by.
 */
@Injectable()
export class MessagesService {
  private readonly redis = inject(Redis);
  private readonly keys = inject(RedisKeys);

  async record(room: string, from: ChatUser, text: string): Promise<ChatMessage> {
    const key = this.keys.messages(room);
    const at = new Date().toISOString();
    const body = JSON.stringify({ from, text, at });
    const id = await this.redis.xadd(key, 'MAXLEN', '~', HISTORY_SIZE, '*', 'm', body);

    await this.redis.expire(key, ROOM_TTL_SECONDS);

    return { id: id!, room, from, text, at };
  }

  /** Up to `limit` messages before the id `before` (or the latest ones), oldest first. */
  async history(room: string, limit: number, before?: string): Promise<ChatMessage[]> {
    // "(" makes the end of the range exclusive: the message `before` itself isn't repeated.
    const end = before === undefined ? '+' : `(${before}`;
    const entries = await this.redis.xrevrange(this.keys.messages(room), end, '-', 'COUNT', limit);

    return entries.reverse().map(([id, fields]) => {
      const { from, text, at } = JSON.parse(fields[1]!) as Omit<ChatMessage, 'id' | 'room'>;

      return { id, room, from, text, at };
    });
  }
}
