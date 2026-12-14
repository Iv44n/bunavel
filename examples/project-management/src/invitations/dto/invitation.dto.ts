import { z } from 'zod';

export const InviteDto = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
});
