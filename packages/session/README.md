# @bunavel/session

Server-side sessions: random ids in signed cookies with key rotation, lazy loading, one write per changed request, regenerate on login, flash messages, rolling, idle and absolute timeouts, and Standard Schema typed data. Stores: memory (LRU), Redis, SQL (Postgres, MySQL, SQLite) or AES-GCM encrypted cookies.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/session`. To install it on its own: `bun add @bunavel/session @bunavel/core @bunavel/http @bunavel/redis @bunavel/sql`.

## Example

```ts
import { Controller, Get, Module, type Ctx } from 'bunavel';
import { SessionModule, memoryStore, session } from 'bunavel/session';

@Controller('cart')
export class CartController {
  @Get()
  async show(ctx: Ctx) {
    return (await session<{ cart: string[] }>(ctx).get('cart')) ?? [];
  }
}

@Module({
  imports: [
    SessionModule.forRoot({
      secrets: [process.env.SESSION_SECRET!], // newest first
      store: memoryStore(), // or redisStore(), sqlStore(), cookieStore()
      ttl: 12 * 60 * 60 * 1000, // 12 hours, in ms
    }),
  ],
  controllers: [CartController],
})
export class AppModule {}
```

## Documentation

- [/docs/http/session](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/http/session.mdx)

## License

MIT
