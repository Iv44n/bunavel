# bunavel

A decorator, module and dependency-injection framework built on Bun primitives. This is the umbrella package: it re-exports the core and HTTP application from its root, every other `@bunavel/*` package from a subpath, and ships the `bunavel` command line.

## Install

```sh
bun add bunavel
```

To start a new project without installing anything first, run `bunx bunavel new my-app`. The `bunavel` package carries the `bunavel` bin (`@bunavel/cli` does not declare one). Integrations with optional peers (for example `inngest`, `graphql` and `graphql-ws`, `better-auth`, `drizzle-orm`) are installed separately when you use them; each package's README lists them.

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
