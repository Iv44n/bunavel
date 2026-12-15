# @bunavel/throttler

Rate limiting: `ThrottlerModule`, `ThrottlerGuard`, `@Throttle` and `@SkipThrottle`, with in-memory and Bun.redis stores.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/throttler`. To install it on its own: `bun add @bunavel/throttler @bunavel/core @bunavel/http`.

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
