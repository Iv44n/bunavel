import { z } from 'zod';
import { ObjectIdString } from '../../common/object-id';

export const CreateCatDto = z.object({
  name: z.string().min(1),
  age: z.number().int().min(0),
});

export const UpdateCatDto = CreateCatDto.partial();

export const AdoptCatDto = z.object({ ownerId: ObjectIdString });

export const CatIdParams = z.object({ id: ObjectIdString });

export type CreateCat = z.output<typeof CreateCatDto>;
export type UpdateCat = z.output<typeof UpdateCatDto>;
