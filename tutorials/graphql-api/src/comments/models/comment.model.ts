import { Field, ID, ObjectType } from 'bunavel/graphql';

@ObjectType()
export class Comment {
  @Field(() => ID) id!: string;
  @Field(() => ID) postId!: string;
  @Field(String) body!: string;
  @Field(() => Date) createdAt!: Date;

  authorId!: number;
}
