import type { ChatUser } from '../../users/interfaces/chat-user.interface';

export interface ChatMessage {
  /** The Redis stream id, `<ms>-<seq>`: increases within a room, and is what history pages by. */
  id: string;
  room: string;
  from: ChatUser;
  text: string;
  at: string;
}
