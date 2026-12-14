import { Field, ID, ObjectType } from 'bunavel/graphql';

@ObjectType({ description: 'A blog post: a draft until its author publishes it' })
export class Post {
  @Field(() => ID) id!: string;
  @Field(String) title!: string;
  @Field(String) body!: string;
  @Field(() => Date, { nullable: true, description: 'Null while the post is a draft' })
  publishedAt!: Date | null;

  @Field(() => Date) createdAt!: Date;

  // Not in the schema: the `author` field resolver loads the user from it.
  authorId!: number;
}
