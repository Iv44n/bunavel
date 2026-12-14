import { z } from 'zod';

export const CatBody = z.object({ name: z.string().trim().min(1).max(50) });
export const CatParams = z.object({ id: z.coerce.number().int().positive() });
