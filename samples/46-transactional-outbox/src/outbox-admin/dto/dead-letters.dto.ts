import { z } from 'zod';

export const DeadLettersQuery = z.object({ topic: z.string().min(1).optional() });

export const RequeueDto = z.object({ ids: z.array(z.string().min(1)).min(1) });
