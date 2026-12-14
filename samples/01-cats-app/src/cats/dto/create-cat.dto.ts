import { z } from 'zod';

export const CreateCatDto = z.object({
  name: z.string().min(1),
  age: z.number().int().nonnegative(),
  breed: z.string().min(1),
});

export type CreateCatDto = z.output<typeof CreateCatDto>;
