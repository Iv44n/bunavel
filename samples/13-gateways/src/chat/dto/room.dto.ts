import { z } from 'zod';

export const RoomSchema = z.object({
  room: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9-]+$/, 'Use lowercase letters, digits and dashes'),
});

export type RoomDto = z.output<typeof RoomSchema>;
