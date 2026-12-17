# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While bunavel is at 0.x, a
minor release may include breaking changes.

## [Unreleased]

The first release, 0.1.0, will contain:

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
  single-file executables with `Bun.build`.
- Documentation, tutorials and samples.

[Unreleased]: https://github.com/faithfulojebiyi/bunavel/commits/main
