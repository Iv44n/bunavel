import { z } from 'zod';

export const CreateCatDto = z.object({
  // A message that is a catalog key is translated, with {field} and {minimum} as arguments.
  name: z.string().min(3, 'errors.name_short'),
  // No message: the issue's code finds validation.too_small_number or validation.invalid_type.
  age: z.number().int().min(0),
});

export const CatIdParams = z.object({ id: z.coerce.number().int().positive() });

export type CreateCat = z.output<typeof CreateCatDto>;
