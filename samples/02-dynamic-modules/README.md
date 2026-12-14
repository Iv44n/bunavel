# 02 · Dynamic modules

A configurable `ConfigModule` of its own: `forRoot({ folder })` takes options when imported, and
`forRootAsync({ imports, inject, useFactory })` computes them with a factory that injects other
providers. `ConfigService` loads `config/<NODE_ENV>.json` at boot, and the module is global, so
`GreetingModule` injects `ConfigService` without importing `ConfigModule`.

This `ConfigModule` is a teaching example of the pattern. For configuration in a real app, use
bunavel's own `ConfigModule` from `bunavel/config` (see [Configuration](/docs/application/configuration)).

## Run it

```sh
bun src/main.ts                      # loads config/development.json, PORT defaults to 3000
NODE_ENV=production bun src/main.ts  # loads config/production.json
bun test                             # bun test sets NODE_ENV=test: config/test.json
```

## Try it

```sh
$ curl localhost:3000/
{"environment":"development","message":"Hello, developer!"}

$ curl localhost:3000/config/cacheTtl
{"cacheTtl":5}

$ curl localhost:3000/config/nope
{"statusCode":404,"message":"No config key \"nope\""}

# started with NODE_ENV=production
$ curl localhost:3000/
{"environment":"production","message":"Welcome, customer!"}
```

## What to look at

- `src/config/config.module.ts`: the static `@Module()` part (the service, exported) merged with what
  `forRoot()` / `forRootAsync()` return (the options provider and `global`).
- `src/config/config.service.ts`: reads the options with `inject(CONFIG_OPTIONS)` and loads the file in
  `onModuleInit()`, so a missing file fails the boot.
- `test/config.e2e.test.ts`: two feature modules in one app, each importing its own
  `forRoot({ global: false })`, answer with their own options; `global: false` hides the service from
  modules that don't import it; and `forRootAsync()` injects a provider from its `imports`.

## Docs

- [Dynamic modules](/docs/fundamentals/dynamic-modules)
- [Modules](/docs/overview/modules#dynamic-modules), [Async providers](/docs/fundamentals/async-providers)
