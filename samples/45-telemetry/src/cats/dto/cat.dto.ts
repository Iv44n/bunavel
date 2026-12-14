import { z } from 'zod';

export const CatIdParams = z.object({ id: z.coerce.number().int().positive() });

export const AdoptCatDto = z.object({ adopter: z.string().min(1) });
