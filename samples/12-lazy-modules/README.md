# 12 · Lazy-loading modules

`ReportsModule` stands in for a feature with heavy dependencies. It isn't in any `imports` list, so
boot doesn't read its files. The first `GET /reports/:kind` imports it with a dynamic `import()` and
loads it with `LazyModuleLoader`, which builds its providers and runs their `onModuleInit`. Later
requests, and concurrent first requests, get the same cached module.

## Run it

```sh
bun src/main.ts     # PORT defaults to 3000
bun test
```

## Try it

```sh
$ curl localhost:3000/status
{"events":[]}

$ curl -w '  (%{time_total}s)\n' localhost:3000/reports/summary
{"kind":"summary","currency":"EUR","total":4040,"months":3}  (0.057279s)

$ curl -w '  (%{time_total}s)\n' localhost:3000/reports/sales
{"kind":"sales","currency":"EUR","rows":[{"month":"2026-10","total":1200},{"month":"2026-11","total":1850},{"month":"2026-12","total":990}]}  (0.000825s)

$ curl localhost:3000/status
{"events":["ReportsModule loaded"]}
```

The first report pays for the load (here a simulated 50 ms warm-up in `onModuleInit`); the second is
served from the already loaded module.

## What to look at

- `src/api/reports.controller.ts`: `await import('../reports/reports.module')`, then
  `this.loader.load(() => reportsModule)`. The `ReportsService` token comes from the same dynamic import,
  so nothing imports the reports files statically.
- `src/reports/reports.module.ts`: a providers-only module (lazy modules can't declare controllers),
  configured with `forRoot()`; the `DynamicModule` object is created once so the loader's cache hits.
- `src/core/core.module.ts`: global, so the lazy module can inject `LoadLog` without importing it.
- `test/lazy.e2e.test.ts`: one load per app, concurrent loads shared, controllers refused, and a fresh
  process that boots without evaluating `reports.module.ts`.

## Docs

- [Lazy-loading modules](/docs/fundamentals/lazy-loading-modules)
- [Module reference](/docs/fundamentals/module-reference), [Dynamic modules](/docs/fundamentals/dynamic-modules)
