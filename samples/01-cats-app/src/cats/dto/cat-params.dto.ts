import { z } from 'zod';

export const CatParams = z.object({
  id: z.coerce.number().int().positive(),
});
