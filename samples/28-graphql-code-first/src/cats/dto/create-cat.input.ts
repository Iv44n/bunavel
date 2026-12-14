import { Field, ID, InputType, Int } from 'bunavel/graphql';
import { z } from 'zod';

/** The GraphQL shape of the argument. */
@InputType()
export class CreateCatInput {
  @Field(String) name!: string;
  @Field(() => Int) age!: number;
  @Field(String, { nullable: true }) nickname?: string | null;
  @Field(() => ID) ownerId!: string;
}

/** The rules GraphQL's types can't express, checked before the resolver runs. */
export const CreateCatSchema = z.object({
  name: z.string().trim().min(2),
  age: z.number().int().nonnegative().max(30),
  nickname: z.string().trim().min(1).nullish(),
  ownerId: z.string(),
});

export type CreateCat = z.output<typeof CreateCatSchema>;
