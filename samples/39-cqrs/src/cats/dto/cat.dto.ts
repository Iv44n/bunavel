import { z } from 'zod';

export const CreateCatDto = z.object({ name: z.string().min(1) });

export const RenameCatDto = z.object({ name: z.string().min(1) });

export const AdoptCatDto = z.object({ owner: z.string().min(1) });

export const ListCatsQuery = z.object({ available: z.stringbool().optional() });

export const CatIdParams = z.object({ id: z.coerce.number().int().positive() });
