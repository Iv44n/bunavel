import { Field, ObjectType } from 'bunavel/graphql';
import { User } from '../../users/models/user.model';

@ObjectType({ description: 'A new session' })
export class AuthPayload {
  @Field(String, { description: 'Send it as `Authorization: Bearer <token>`' })
  token!: string;

  @Field(() => User) user!: User;
}
