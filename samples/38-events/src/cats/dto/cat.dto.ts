import { z } from 'zod';

export const CreateCatDto = z.object({ name: z.string().min(1) });

export const AdoptCatDto = z.object({ owner: z.string().min(1) });

export const VetVisitDto = z.object({
  kind: z.enum(['checkup', 'vaccination']),
  vet: z.string().min(1),
});

export const CatIdParams = z.object({ id: z.coerce.number().int().positive() });

export type CreateCat = z.output<typeof CreateCatDto>;
export type VetVisitInput = z.output<typeof VetVisitDto>;
