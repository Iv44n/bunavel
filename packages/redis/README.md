# @bunavel/redis

`RedisModule` and `CacheModule` on Bun's native Redis client.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/redis`. To install it on its own: `bun add @bunavel/redis @bunavel/core` (add `@bunavel/http` if you use the health indicator).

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

- [/docs/application/redis](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/redis.mdx)
- [/docs/application/caching](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/caching.mdx)

## License

MIT
