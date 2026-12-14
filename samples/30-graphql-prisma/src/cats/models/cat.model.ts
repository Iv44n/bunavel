import { Field, Int, ObjectType } from 'bunavel/graphql';

@ObjectType({ description: 'A cat' })
export class Cat {
  @Field(() => Int) id!: number;
  @Field(String) name!: string;
  @Field(() => Int) age!: number;

  // The foreign key: read by the `owner` field resolver, not part of the schema.
  ownerId!: number | null;
}
