# @bunavel/http

Controllers, the `Bun.serve({ routes })` route compiler, the application lifecycle and WebSocket gateways for bunavel.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it from its root import, and the WebSocket gateways as `bunavel/ws`. To install it on its own: `bun add @bunavel/http @bunavel/core`.

## Example

```ts
import { Bunavel, Controller, Get, Module, inject } from 'bunavel';
import { AppService } from './app.service';

@Controller()
export class AppController {
  private readonly appService = inject(AppService);

  @Get('/')
  getHello() {
    return this.appService.getHello();
  }
}

@Module({ controllers: [AppController], providers: [AppService] })
class AppModule {}

const app = await Bunavel.create(AppModule);
await app.listen();
```

## Documentation

- [/docs/overview/controllers](/docs/overview/controllers)
- [/docs/overview/first-steps](/docs/overview/first-steps)
- [/docs/http/http-server](/docs/http/http-server)
- [/docs/websockets/gateways](/docs/websockets/gateways)

## License

MIT
