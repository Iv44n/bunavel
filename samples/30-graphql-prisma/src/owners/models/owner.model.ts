import { Field, Int, ObjectType } from 'bunavel/graphql';

@ObjectType({ description: 'A person who looks after cats' })
export class Owner {
  @Field(() => Int) id!: number;
  @Field(String) name!: string;
  @Field(() => Int, { description: 'Kept up to date when a cat is adopted' })
  catCount!: number;
}
