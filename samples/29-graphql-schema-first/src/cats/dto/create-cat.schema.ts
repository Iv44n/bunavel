import { z } from 'zod';

/**
 * Validates every argument of `createCat` as one object. The SDL already declares the
 * arguments and their GraphQL types; this adds the rules it can't express.
 */
export const CreateCatArgs = z.object({
  input: z.object({
    name: z.string().trim().min(2),
    age: z.number().int().nonnegative().max(30),
    nickname: z.string().trim().min(1).nullish(),
    ownerId: z.string(),
  }),
});

export type CreateCatArgs = z.output<typeof CreateCatArgs>;
export type CreateCat = CreateCatArgs['input'];
