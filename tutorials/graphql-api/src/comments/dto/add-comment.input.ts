import { Field, ID, InputType } from 'bunavel/graphql';
import { z } from 'zod';
import { IdSchema } from '../../common/id.schema';

@InputType()
export class AddCommentInput {
  @Field(() => ID) postId!: string;
  @Field(String) body!: string;
}

export const AddCommentSchema = z.object({
  postId: IdSchema,
  body: z.string().trim().min(1).max(5_000),
});

export type AddComment = z.output<typeof AddCommentSchema>;
