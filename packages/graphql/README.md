# @bunavel/graphql

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

GraphQL for bunavel: code-first and schema-first resolvers over graphql-js, served on `Bun.serve` routes, with guards, interceptors, filters, Standard Schema arguments and graphql-ws subscriptions on Bun's native WebSocket.

## Install

```sh
bun add bunavel graphql graphql-ws
```

`graphql` 16.8.1 or later, or 17, is required. `bunavel` re-exports this package as `bunavel/graphql`.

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

- [/docs/graphql/quick-start](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/graphql/quick-start.mdx)
- [/docs/graphql/resolvers](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/graphql/resolvers.mdx)
- [/docs/graphql/schema-first](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/graphql/schema-first.mdx)
- [/docs/graphql/subscriptions](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/graphql/subscriptions.mdx)

## License

MIT
