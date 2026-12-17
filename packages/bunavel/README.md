# bunavel

A decorator, module and dependency-injection framework built on Bun primitives. It is the one package to install: the core and HTTP application come from its root, every other module from a subpath (`bunavel/sql`, `bunavel/graphql`, ...), and it ships the `bunavel` command line.

## Install

```sh
bun add bunavel
```

To start a new project without installing anything first, run `bunx bunavel new my-app`. The `bunavel` package carries the `bunavel` bin. Integrations with optional peers (for example `inngest`, `graphql` and `graphql-ws`, `better-auth`, `drizzle-orm`) are installed separately when you use them; a module that needs one names it, with the `bun add` command, when it loads.

## Example

```ts
import { Bunavel, Controller, Get, Module } from 'bunavel';

@Controller()
class AppController {
  @Get('/')
  hello() {
    return 'Hello World!';
  }
}

@Module({ controllers: [AppController] })
class AppModule {}

const app = await Bunavel.create(AppModule);
app.enableShutdownHooks();
const server = await app.listen();
console.log(`Application is running on ${server.url}`);
```

## Documentation

- `/docs`
- [/docs/discover/packages](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/discover/packages.mdx)
- [/docs/overview/first-steps](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/overview/first-steps.mdx)

## License

MIT
