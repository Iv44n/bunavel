import type { ChatMessage } from './chat-message.interface';

export interface Conversation {
  id: string;
  ownerId: string;
  createdAt: string;
  messages: ChatMessage[];
}
