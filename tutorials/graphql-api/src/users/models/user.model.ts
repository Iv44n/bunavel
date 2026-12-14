import { Field, ID, ObjectType } from 'bunavel/graphql';

@ObjectType({ description: 'Someone who writes posts and comments' })
export class User {
  @Field(() => ID) id!: string;
  @Field(String) name!: string;
}
