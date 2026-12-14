import { z } from 'zod';

export const CreateSessionDto = z.object({
  user: z.string().min(1),
  ttlSeconds: z.number().int().min(0).max(86_400),
});

export type CreateSession = z.output<typeof CreateSessionDto>;
