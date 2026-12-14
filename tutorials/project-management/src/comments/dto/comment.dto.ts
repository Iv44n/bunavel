import { z } from 'zod';

export const AddCommentDto = z.object({ body: z.string().trim().min(1).max(5_000) });
