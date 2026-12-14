import { z } from 'zod';

export const ChatRequestDto = z.object({
  message: z.string().trim().min(1).max(4000),
  /** Continue a conversation; a new one starts when left out. */
  conversationId: z.uuid().optional(),
});

export const ConversationParams = z.object({ id: z.uuid() });
