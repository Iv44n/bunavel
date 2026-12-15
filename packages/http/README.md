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

- [/docs/overview/controllers](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/overview/controllers.mdx)
- [/docs/overview/first-steps](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/overview/first-steps.mdx)
- [/docs/http/http-server](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/http/http-server.mdx)
- [/docs/websockets/gateways](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/websockets/gateways.mdx)

## License

MIT
