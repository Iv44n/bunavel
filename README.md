<p align="center">
  <a href="https://bunavel.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
      <img src=".github/assets/logo-light.svg" alt="" width="160">
    </picture>
  </a>
</p>

<h1 align="center">bunavel</h1>

<p align="center">
  An enterprise-ready framework for building efficient, scalable server-side applications, built on
  <a href="https://bun.com">Bun</a>'s own primitives.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/bunavel"><img src="https://img.shields.io/npm/v/bunavel" alt="npm"></a>
  <a href="https://github.com/faithfulojebiyi/bunavel/actions/workflows/ci.yml"><img src="https://github.com/faithfulojebiyi/bunavel/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/faithfulojebiyi/bunavel"><img src="https://img.shields.io/github/stars/faithfulojebiyi/bunavel?style=social" alt="GitHub stars"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://bunavel.com/docs">Documentation</a> ·
  <a href="https://bunavel.com/docs/discover/benchmarks">Benchmarks</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/faithfulojebiyi/bunavel/issues">Issues</a> ·
  <a href="https://x.com/Bunaveljs">X (Twitter)</a>
</p>

### [Read the docs →](https://bunavel.com/docs)

## Description

bunavel gives an application controllers, providers, modules with clear boundaries, dependency
injection, and one place each for validation, authentication and error handling, so a project keeps
its shape as it grows. It does the expensive work once, at boot, so each request pays only for what
its route uses:

- **Routing.** Every controller route compiles at boot to one flat function, handed to
  `Bun.serve({ routes })`, so Bun's native router does the matching.
- **Dependency injection.** Modules with imports, exports, global and dynamic `forRoot()` modules,
  and an `inject()` function. TC39 standard decorators: no `reflect-metadata`, no
  `experimentalDecorators`.
- **Validation.** Any [Standard Schema](https://standardschema.dev) library: zod, valibot or arktype.
  `Ctx<'/users/:id', { body: typeof Schema }>` types the handler, and a mismatch is a compile error.
- **Built on Bun.** `Bun.sql`, `Bun.redis`, `Bun.S3Client`, `Bun.cron` and Bun's WebSocket server
  underneath, `bun test` for testing, and `Bun.build` for bundling and single-file executables. No
  compile step during development.

On routing, guards, validation and middleware, bunavel serves 0.92× to 0.97× the requests per
second of hand-written `Bun.serve`, and 1.4 to 2.7 times NestJS
([benchmarks](https://bunavel.com/docs/discover/benchmarks)).

## Quick start

```sh
bunx bunavel new my-api
cd my-api
bun run start:dev
```

Or add it to any Bun project with `bun add bunavel`. An application can be this small:

```ts
import { Bunavel, Controller, Get, Module } from 'bunavel';

@Controller()
class AppController {
  @Get()
  hello() {
    return 'Hello, bunavel!';
  }
}

@Module({ controllers: [AppController] })
class AppModule {}

const app = await Bunavel.create(AppModule);
await app.listen(3000);
```

Save it as `main.ts` and run it with `bun main.ts`. [First steps](docs/content/docs/overview/first-steps.mdx) walks through a
generated project and builds a small application from there.

## Documentation

The documentation lives in [`docs/`](docs/content/docs/index.mdx), a site you can run with
`cd docs && bun install && bun run dev`. The running site also serves it as markdown for coding agents, at
`/llms.txt` and `/llms-full.txt`.

- [Overview](docs/content/docs/overview/first-steps.mdx): controllers, providers, modules,
  middleware, exception filters, validation, guards, interceptors and custom decorators.
- [Fundamentals](docs/content/docs/fundamentals/custom-providers.mdx): custom and async providers,
  dynamic modules, scopes, lifecycle events, cancellation and testing.
- [CLI](docs/content/docs/cli/overview.mdx): `new`, `generate`, `start`, `build` and `info`, and
  monorepos.
- [Tutorials](docs/content/docs/tutorials/overview.mdx): fifteen complete applications built step by
  step, from a REST API with JWT to microservices over RabbitMQ. The finished apps are in [`tutorials/`](tutorials/).
- [Samples](samples/): small runnable apps, one feature each.

## Packages

Install `bunavel` and import from its subpaths (`bunavel/queue`, `bunavel/microservices/kafka`...).
Most third-party libraries are optional peers, and each is loaded only by the subpath that uses it.

| What you need                                 | Import                                                                                    | Docs                                                                                                                                                                                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Controllers, DI, modules, gateways            | `bunavel`, `bunavel/ws`                                                                   | [Overview](docs/content/docs/overview/controllers.mdx), [WebSockets](docs/content/docs/websockets/gateways.mdx)                                                                                                                                                                 |
| Configuration                                 | `bunavel/config`                                                                          | [Configuration](docs/content/docs/application/configuration.mdx)                                                                                                                                                                                                                |
| SQL, Drizzle, Prisma, TypeORM, Mongoose       | `bunavel/sql`, `bunavel/drizzle`, `bunavel/prisma`, `bunavel/typeorm`, `bunavel/mongoose` | [Data](docs/content/docs/data/overview.mdx)                                                                                                                                                                                                                                     |
| Redis, caching                                | `bunavel/redis`                                                                           | [Redis](docs/content/docs/data/redis.mdx), [Caching](docs/content/docs/data/caching.mdx)                                                                                                                                                                                        |
| Authentication, sessions, permissions         | `bunavel/auth`, `bunavel/session`                                                         | [Authentication](docs/content/docs/security/authentication.mdx), [Authorization](docs/content/docs/security/authorization.mdx), [Sessions](docs/content/docs/http/session.mdx)                                                                                                  |
| Rate limiting, CORS, CSRF, security headers   | `bunavel/throttler`, `bunavel`                                                            | [Security](docs/content/docs/security/rate-limiting.mdx)                                                                                                                                                                                                                        |
| Files, S3 included                            | `bunavel/storage`                                                                         | [File storage](docs/content/docs/application/file-storage.mdx)                                                                                                                                                                                                                  |
| Email                                         | `bunavel/mail`                                                                            | [Mail](docs/content/docs/application/mail.mdx)                                                                                                                                                                                                                                  |
| Outbound HTTP calls                           | `bunavel/http-client`                                                                     | [HTTP client](docs/content/docs/application/http-client.mdx)                                                                                                                                                                                                                    |
| Translations                                  | `bunavel/i18n`                                                                            | [Internationalization](docs/content/docs/application/internationalization.mdx)                                                                                                                                                                                                  |
| Queues, scheduled jobs, events, CQRS, Inngest | `bunavel/queue`, `bunavel/schedule`, `bunavel/events`, `bunavel/cqrs`, `bunavel/inngest`  | [Queues](docs/content/docs/application/queues.mdx), [Scheduling](docs/content/docs/application/task-scheduling.mdx), [Events](docs/content/docs/application/events.mdx), [CQRS](docs/content/docs/recipes/cqrs.mdx), [Inngest](docs/content/docs/application/inngest/index.mdx) |
| Retries, timeouts, circuit breakers           | `bunavel/resilience`                                                                      | [Resilience](docs/content/docs/reliability/resilience.mdx)                                                                                                                                                                                                                      |
| Idempotency keys, locks, outbox, workflows    | `bunavel/idempotency`, `bunavel/locks`, `bunavel/outbox`, `bunavel/workflows`             | [Reliability](docs/content/docs/reliability/idempotency-keys.mdx)                                                                                                                                                                                                               |
| Health checks                                 | `bunavel/health`                                                                          | [Health checks](docs/content/docs/reliability/health-checks.mdx)                                                                                                                                                                                                                |
| Webhooks, sending and receiving               | `bunavel/webhooks`                                                                        | [Webhooks](docs/content/docs/http/webhooks/index.mdx)                                                                                                                                                                                                                           |
| GraphQL                                       | `bunavel/graphql`                                                                         | [GraphQL](docs/content/docs/graphql/quick-start.mdx)                                                                                                                                                                                                                            |
| Microservices                                 | `bunavel/microservices`                                                                   | [Microservices](docs/content/docs/microservices/overview.mdx)                                                                                                                                                                                                                   |
| OpenAPI                                       | `bunavel/openapi`                                                                         | [OpenAPI](docs/content/docs/openapi/introduction.mdx)                                                                                                                                                                                                                           |
| Logging, tracing, metrics                     | `bunavel/logger`, `bunavel/telemetry`                                                     | [Observability](docs/content/docs/observability/overview.mdx)                                                                                                                                                                                                                   |
| Testing                                       | `bunavel/testing`                                                                         | [Testing](docs/content/docs/fundamentals/testing.mdx)                                                                                                                                                                                                                           |

[Modules](docs/content/docs/discover/packages.mdx) lists every module inside `bunavel` and the optional peers each one needs.

## Development

```sh
bun install
bun run prisma:generate   # the Prisma suites' client, before bun test and bun run typecheck
bun test                  # suites that need Postgres, Redis or a broker skip without their TEST_* URL
bun run typecheck
bun run lint              # oxlint; bun run lint:padding checks blank lines between statements
bun run fmt               # bun fmt; CI runs bun run fmt:check
```

The benchmarks are in [`bench/`](bench/); [Benchmarks](https://bunavel.com/docs/discover/benchmarks)
has the method, the results and the commands to reproduce them.

## License

[MIT](LICENSE)
