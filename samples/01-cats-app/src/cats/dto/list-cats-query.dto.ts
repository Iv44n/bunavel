import { z } from 'zod';

export const ListCatsQuery = z.object({
  limit: z.coerce.number().int().positive().max(100).default(20),
});
