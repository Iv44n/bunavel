import { z } from 'zod';

export const RoomName = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9-]+$/, 'Use lowercase letters, digits and dashes');

export const RoomDto = z.object({ room: RoomName });

export const SayDto = RoomDto.extend({ text: z.string().trim().min(1).max(2000) });

export const TypingDto = RoomDto.extend({ typing: z.boolean() });

export const HistoryDto = RoomDto.extend({
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,10}$/, 'Not a message id')
    .optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export const RoomParams = z.object({ room: RoomName });
