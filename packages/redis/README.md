# @bunavel/redis

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

`RedisModule` and `CacheModule` on Bun's native Redis client.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/redis`.

## Example

```ts
import { Injectable, Module, inject } from 'bunavel';
import { Redis, RedisModule } from 'bunavel/redis';

@Module({
  imports: [RedisModule.forRoot()], // or forRoot('redis://localhost:6379')
})
export class AppModule {}

@Injectable()
export class CatsCounter {
  private readonly redis = inject(Redis);

  views(id: number) {
    return this.redis.incr(`cats:${id}:views`);
  }
}
```

## Documentation

- [/docs/data/redis](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/redis.mdx)
- [/docs/data/caching](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/data/caching.mdx)

## License

MIT
