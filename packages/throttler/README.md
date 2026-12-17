# @bunavel/throttler

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Rate limiting: `ThrottlerModule`, `ThrottlerGuard`, `@Throttle` and `@SkipThrottle`, with in-memory and Bun.redis stores.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/throttler`.

## Example

```ts
import { Bunavel, Controller, Get, Module, Post } from 'bunavel';
import {
  SkipThrottle,
  Throttle,
  ThrottlerGuard,
  ThrottlerModule,
  minutes,
} from 'bunavel/throttler';

@Controller('/auth')
export class AuthController {
  @Post('/login')
  @Throttle({ default: { limit: 5 } })
  login() {}

  @Get('/health')
  @SkipThrottle()
  health() {}
}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: minutes(1), limit: 100 }])],
  controllers: [AuthController],
})
export class AppModule {}

const app = await Bunavel.create(AppModule);

app.useGlobalGuards(ThrottlerGuard);
await app.listen(3000);
```

## Documentation

- [/docs/security/rate-limiting](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/security/rate-limiting.mdx)

## License

MIT
