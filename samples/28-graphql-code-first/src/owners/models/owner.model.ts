import { Field, ID, ObjectType } from 'bunavel/graphql';

@ObjectType({ description: 'A person who looks after cats' })
export class Owner {
  @Field(() => ID) id!: string;
  @Field(String) name!: string;
}
