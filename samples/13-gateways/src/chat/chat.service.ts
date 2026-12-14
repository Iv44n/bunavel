import { Injectable } from 'bunavel';
import type { ChatMessage } from './interfaces/chat-message.interface';

const HISTORY_SIZE = 50;

/** Keeps the last messages of each room in memory. */
@Injectable()
export class ChatService {
  private readonly rooms = new Map<string, ChatMessage[]>();

  record(room: string, from: string, text: string): ChatMessage {
    const message = { room, from, text, at: new Date().toISOString() };
    const log = this.rooms.get(room) ?? [];

    log.push(message);

    if (log.length > HISTORY_SIZE) log.shift();

    this.rooms.set(room, log);

    return message;
  }

  history(room: string): readonly ChatMessage[] {
    return this.rooms.get(room) ?? [];
  }
}
