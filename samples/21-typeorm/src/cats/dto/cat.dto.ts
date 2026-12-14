import { z } from 'zod';

export const CreateCatDto = z.object({
  name: z.string().min(1),
  age: z.number().int().min(0),
});

export const UpdateCatDto = CreateCatDto.partial();

export const AdoptCatDto = z.object({ ownerId: z.number().int().positive() });

export const CatIdParams = z.object({ id: z.coerce.number().int().positive() });

export type CreateCat = z.output<typeof CreateCatDto>;
export type UpdateCat = z.output<typeof UpdateCatDto>;
