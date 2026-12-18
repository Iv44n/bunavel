# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While bunavel is at 0.x, a
minor release may include breaking changes.

## [Unreleased]

### Added

- **`bunavel outbox migrate | status | sql`.** The outbox schema is now versioned, with a migrations
  table. `migrate` applies the versions a database is missing (a deploy step), `status` shows the
  version and tables and exits 1 when they're behind (CI), and `sql` prints the DDL, version record
  included, for your own migration tool. The same steps are exported as `migrateOutboxSchema()` and
  `outboxSchemaStatus()` from `bunavel/outbox`. An outbox created by 0.1.0 has no version record:
  run `bunavel outbox migrate` once (with `--table` / `--inbox-table` if you kept the old names)
  before booting with `ensureSchema` off.

### Changed

- **Breaking: every table bunavel creates is now prefixed `bunavel_`**, so none can clash with an
  app's own tables (an app's `sessions` or `locks` table, for one). Set the option shown to keep a
  table created by 0.1.0, or rename it. A store with default names refuses to boot when the
  database has its 0.1.0 table but not the new one, and names the option, instead of quietly
  starting on a new, empty table:

  | Module                  | 0.1.0                                                               | Now                                                                                | Option                |
  | ----------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------- |
  | Outbox                  | `outbox_messages`, `outbox_inbox` (`outbox_messages_keys` on MySQL) | `bunavel_outbox_messages`, `bunavel_outbox_inbox` (`bunavel_outbox_messages_keys`) | `table`, `inboxTable` |
  | Sessions (SQL store)    | `sessions`                                                          | `bunavel_sessions`                                                                 | `table`               |
  | Idempotency (SQL store) | `idempotency_keys`                                                  | `bunavel_idempotency_keys`                                                         | `table`               |
  | Locks (Postgres store)  | `locks` and its sequence                                            | `bunavel_locks`                                                                    | `table`               |
  | Webhooks                | `webhook_*`                                                         | `bunavel_webhook_*`                                                                | `prefix`              |
  | Workflows               | `workflow_*`                                                        | `bunavel_workflow_*`                                                               | `store.tablePrefix`   |

### Fixed

- When the CLI was started as `bun path/to/bin.ts` (bypassing the bin's `--no-env-file` shebang) and a default `.env` file exists, `bunavel start` now asks Bun itself which values it loaded from it (a short `bun` child process) instead of parsing the files separately. Before, a variable such as `B=x#y` or `J="a\nb"` in `.env`, which Bun reads differently from the old parser, could override the same variable from `--env-file`.
- Linear-time parsing where CodeQL found polynomial regexes: mail display names, storage keys and trailing-slash trims of configured URLs and paths.

## [0.1.0] - 2026-12-17

The first release. One package, `bunavel`, with an import path per module (`bunavel/sql`,
`bunavel/graphql` and so on) and every third-party library as an optional peer dependency.

### Added

- **Core.** Controllers, providers and modules with dependency injection: imports, exports, global
  and dynamic `forRoot()` modules, scopes, lifecycle events and an `inject()` function, using TC39
  standard decorators (no `reflect-metadata`, no `experimentalDecorators`).
- **HTTP.** Routes compiled at boot and served by `Bun.serve({ routes })`; middleware, guards,
  interceptors, exception filters and custom decorators; validation with any Standard Schema library
  (zod, valibot, arktype) with typed handlers; versioning, file uploads, static files, compression,
  cookies, sessions and server-sent events; multi-process HTTP apps with `Bunavel.cluster`.
- **WebSockets.** Gateways on Bun's WebSocket server (`bunavel/ws`).
- **Data.** `bunavel/sql` on `Bun.sql`, Redis and caching on `Bun.redis`, and integrations for
  Drizzle, Prisma, TypeORM and Mongoose.
- **Application.** Configuration, file storage (S3 included, on `Bun.S3Client`), mail,
  internationalization, queues, scheduled jobs on `Bun.cron`, events, CQRS and Inngest.
- **Security.** Authentication, authorization and permissions (including Better Auth), rate
  limiting, CORS, CSRF, security headers, and encryption and hashing.
- **Reliability.** Retries, timeouts and circuit breakers; idempotency keys, locks, an outbox and
  workflows; health checks; webhooks, sending and receiving; request cancellation.
- **GraphQL**, **OpenAPI**, and **microservices** over TCP, Redis, NATS, RabbitMQ, Kafka, MQTT
  and gRPC.
- **Observability.** Logging, tracing and metrics.
- **Testing.** `bunavel/testing` for `bun test`.
- **CLI.** `new`, `generate`, `start`, `build` and `info`, monorepo support, and bundling and
  single-file executables with `Bun.build`, plus `bunavel build --aot` for Bun's experimental
  ahead-of-time compiler.
- **Optional peers.** A module whose library isn't installed fails at startup with the command to
  run, such as `bunavel/mongoose needs mongoose: bun add mongoose`.
- Documentation, tutorials and samples.

[Unreleased]: https://github.com/faithfulojebiyi/bunavel/compare/v0.1.0...main
[0.1.0]: https://github.com/faithfulojebiyi/bunavel/releases/tag/v0.1.0
