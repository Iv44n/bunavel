import { Field, InputType } from 'bunavel/graphql';
import { z } from 'zod';

@InputType()
export class SignUpInput {
  @Field(String) email!: string;
  @Field(String) name!: string;
  @Field(String) password!: string;
}

/** What GraphQL's types can't say, checked before the resolver runs. */
export const SignUpSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  name: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(200),
});

export type SignUp = z.output<typeof SignUpSchema>;
