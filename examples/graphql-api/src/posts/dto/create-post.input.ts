import { Field, InputType } from 'bunavel/graphql';
import { z } from 'zod';

@InputType()
export class CreatePostInput {
  @Field(String) title!: string;
  @Field(String) body!: string;
}

export const CreatePostSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(50_000),
});

export type CreatePost = z.output<typeof CreatePostSchema>;
