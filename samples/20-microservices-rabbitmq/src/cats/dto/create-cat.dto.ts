import { z } from 'zod';

export const CreateCatSchema = z.object({
  name: z.string().trim().min(1).max(50),
  age: z.number().int().min(0).max(30),
});

export type CreateCatDto = z.output<typeof CreateCatSchema>;
