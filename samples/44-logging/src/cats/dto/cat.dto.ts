import { z } from 'zod';

export const CreateCatDto = z.object({
  name: z.string().min(1),
  age: z.number().int().min(0),
});

export const AdoptCatDto = z.object({
  adopter: z.object({ name: z.string().min(1), phone: z.string().min(5) }),
  // Logged as a field: the key names a secret, so the default redaction censors it.
  paymentToken: z.string().min(1),
});

export const CatIdParams = z.object({ id: z.coerce.number().int().positive() });

export type CreateCat = z.output<typeof CreateCatDto>;
export type AdoptCat = z.output<typeof AdoptCatDto>;
