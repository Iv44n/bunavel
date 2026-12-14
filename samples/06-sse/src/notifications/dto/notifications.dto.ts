import { z } from 'zod';

export const PublishDto = z.object({
  topic: z.string().min(1),
  message: z.string().min(1),
});

export const StreamQuery = z.object({
  /** Only this topic; every topic when left out. */
  topic: z.string().min(1).optional(),
});

export const CountdownQuery = z.object({
  from: z.coerce.number().int().min(1).max(10).default(3),
  delay: z.coerce.number().int().min(0).max(5000).default(1000),
});
