// NestJS 12 with @nestjs/graphql code-first. DRIVER=apollo-express | apollo-fastify | mercurius
// picks the driver and HTTP adapter; runs on Node (dist/) or Bun (main.ts).
import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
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
} from '@nestjs/graphql';
import { MercuriusDriver, type MercuriusDriverConfig } from '@nestjs/mercurius';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { PORT, USERS, postsOf } from '../data';

@ObjectType()
class Post {
  @Field(() => ID) id!: string;
  @Field(() => String) title!: string;
}

@ObjectType()
class User {
  @Field(() => ID) id!: string;
  @Field(() => String) name!: string;
}

@Resolver(() => User)
class UserResolver {
  @Query(() => String)
  hello() {
    return 'world';
  }

  @Query(() => User, { nullable: true })
  user(@Args('id', { type: () => ID }) id: string) {
    return USERS.get(id) ?? null;
  }

  @ResolveField(() => [Post])
  posts(@Parent() user: User) {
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

const driver = process.env.DRIVER ?? 'apollo-express';
const graphql =
  driver === 'mercurius'
    ? GraphQLModule.forRoot<MercuriusDriverConfig>({
        driver: MercuriusDriver,
        autoSchemaFile: true,
        graphiql: false,
      })
    : GraphQLModule.forRoot<ApolloDriverConfig>({
        driver: ApolloDriver,
        autoSchemaFile: true,
        playground: false,
      });

@Module({ imports: [graphql], providers: [UserResolver], controllers: [Health] })
class AppModule {}

const app =
  driver === 'apollo-express'
    ? await NestFactory.create<NestExpressApplication>(AppModule, { logger: false })
    : await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
        logger: false,
      });

await app.listen(PORT, '127.0.0.1');
