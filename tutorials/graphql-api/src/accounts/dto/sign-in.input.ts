import { Field, InputType } from 'bunavel/graphql';
import { z } from 'zod';

@InputType()
export class SignInInput {
  @Field(String) email!: string;
  @Field(String) password!: string;
}

export const SignInSchema = z.object({
  email: z.string().trim().toLowerCase(),
  password: z.string().max(200),
});

export type SignIn = z.output<typeof SignInSchema>;
