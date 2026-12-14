import { Field, ID, Int, ObjectType } from 'bunavel/graphql';

@ObjectType({ description: 'A cat' })
export class Cat {
  @Field(() => ID) id!: string;
  @Field(String) name!: string;
  @Field(() => Int) age!: number;
  @Field(String, { nullable: true, description: 'What the family calls it' })
  nickname?: string | null;

  // No @Field: kept out of the schema, read by the `owner` field resolver.
  ownerId!: string;

  @Field(() => Int, { description: 'Age in human years' })
  get humanAge(): number {
    return this.age * 7;
  }
}
