import { z } from 'zod';

export const AdoptCatSchema = z.object({
  id: z.number().int().positive(),
  adopter: z.string().trim().min(1).max(50),
});

export type AdoptCatDto = z.output<typeof AdoptCatSchema>;
