# @bunavel/graphql

GraphQL for bunavel: code-first and schema-first resolvers over graphql-js, served on `Bun.serve` routes, with guards, interceptors, filters, Standard Schema arguments and graphql-ws subscriptions on Bun's native WebSocket.

## Install

```sh
bun add bunavel graphql graphql-ws
```

`graphql` 16.8.1 or later, or 17, is required. `bunavel` re-exports this package as `bunavel/graphql`. To install it on its own: `bun add @bunavel/graphql @bunavel/core @bunavel/http graphql graphql-ws`.

## Example

```ts
import { inject } from 'bunavel';
import { Args, Field, ID, Int, ObjectType, Query, Resolver } from 'bunavel/graphql';
import { CatsService } from './cats.service';

@ObjectType()
export class Cat {
  @Field(() => ID) id!: string;
  @Field(String) name!: string;
  @Field(() => Int) age!: number;
}

@Resolver(() => Cat)
export class CatsResolver {
  private readonly catsService = inject(CatsService);

  @Query(() => [Cat])
  cats(): Cat[] {
    return this.catsService.findAll();
  }

  @Query(() => Cat, { nullable: true })
  @Args('id', () => ID)
  cat(id: string): Cat | undefined {
    return this.catsService.findOne(id);
  }
}
```

## Documentation

- [/docs/graphql/quick-start](/docs/graphql/quick-start)
- [/docs/graphql/resolvers](/docs/graphql/resolvers)
- [/docs/graphql/schema-first](/docs/graphql/schema-first)
- [/docs/graphql/subscriptions](/docs/graphql/subscriptions)

## License

MIT
