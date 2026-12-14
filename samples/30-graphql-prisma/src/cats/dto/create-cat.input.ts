import { Field, InputType, Int } from 'bunavel/graphql';
import { z } from 'zod';

@InputType()
export class CreateCatInput {
  @Field(String) name!: string;
  @Field(() => Int) age!: number;
}

export const CreateCatSchema = z.object({
  name: z.string().trim().min(2),
  age: z.number().int().nonnegative().max(30),
});

export type CreateCat = z.output<typeof CreateCatSchema>;
