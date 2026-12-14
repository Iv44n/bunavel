import { z } from 'zod';
import { RoomSchema } from './room.dto';

export const SendMessageSchema = RoomSchema.extend({
  text: z.string().trim().min(1).max(500),
});

export type SendMessageDto = z.output<typeof SendMessageSchema>;
