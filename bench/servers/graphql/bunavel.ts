import { Bunavel, Controller, Get, Module } from 'bunavel';
import {
  Args,
  Field,
  GraphQLModule,
  ID,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from 'bunavel/graphql';
import { PORT, USERS, postsOf } from './data';

@ObjectType()
class Post {
  @Field(() => ID) id!: string;
  @Field(String) title!: string;
}

@ObjectType()
class User {
  @Field(() => ID) id!: string;
  @Field(String) name!: string;
}

@Resolver(() => User)
class UserResolver {
  @Query(() => String)
  hello() {
    return 'world';
  }

  @Query(() => User, { nullable: true })
  @Args('id', () => ID)
  user(id: string) {
    return USERS.get(id) ?? null;
  }

  @ResolveField(() => [Post])
  @Parent()
  posts(user: User) {
    return postsOf(user.id);
  }
}

@Controller()
class Health {
  @Get('/health')
  health() {
    return 'ok';
  }
}

@Module({ imports: [GraphQLModule.forRoot({})], providers: [UserResolver], controllers: [Health] })
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.listen(PORT);
