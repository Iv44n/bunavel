import { z } from 'zod';

// `.meta({ id })` makes a schema a named component under components.schemas.
export const Cat = z
  .object({
    id: z.number().int().describe('Cat id'),
    name: z.string(),
    age: z.number().int().min(0),
    breed: z.enum(['Tabby', 'Siamese', 'Persian', 'Other']),
  })
  .meta({ id: 'Cat', description: 'A cat in the shelter' });

export type Cat = z.output<typeof Cat>;

export const CreateCatDto = z
  .object({
    name: z.string().min(1).describe('Display name'),
    age: z.number().int().min(0),
    breed: Cat.shape.breed.default('Other'),
  })
  .meta({ id: 'CreateCat' });

export type CreateCatDto = z.output<typeof CreateCatDto>;

export const CatParams = z.object({ id: z.coerce.number().int().positive().describe('Cat id') });

export const ListCatsQuery = z.object({
  breed: Cat.shape.breed.optional().describe('Only cats of this breed'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
