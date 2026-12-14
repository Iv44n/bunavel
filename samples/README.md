# Samples

Small, complete apps, one feature each. Every sample has a README with the commands to run it and
real output, its own `tsconfig.json`, and tests. Most start the same way:

```sh
bun install         # once, at the repo root
cd samples/01-cats-app
bun src/main.ts     # or bun test
```

A few differ: 03 is a command-line tool, 14 to 20 start a service (`bun src/service.ts`) next to
the API, 23 and 30 generate a Prisma client first, and 54 builds a binary. Each README has the
exact commands.

Samples that use Postgres, Redis, MongoDB, a broker or S3 read its address from the environment.
The tests that need one are skipped unless its `TEST_*` variable is set (`TEST_PG_URL`,
`TEST_REDIS_URL`, `TEST_KAFKA_BROKERS`, ...); the rest still run. Each README says which.

## HTTP and core

| Sample                                         | What it shows                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| [01-cats-app](01-cats-app)                     | Controllers, providers, modules, guards, interceptors, filters, middleware |
| [02-dynamic-modules](02-dynamic-modules)       | A module of your own with `forRoot()` and `forRootAsync()`                 |
| [03-standalone-context](03-standalone-context) | A command-line tool on `Bunavel.createApplicationContext()`                |
| [04-serve-static](04-serve-static)             | Static files with `useStaticAssets()`                                      |
| [05-file-upload](05-file-upload)               | Multipart uploads with validation                                          |
| [06-sse](06-sse)                               | Server-Sent Events                                                         |
| [07-zod-validation](07-zod-validation)         | Validation and transforms with zod, typed handlers                         |
| [08-valibot-validation](08-valibot-validation) | The same with valibot, and problem-details errors                          |
| [09-hot-reload](09-hot-reload)                 | `bun --hot` with state kept across reloads                                 |
| [10-versioning](10-versioning)                 | URI, header, media-type and custom versioning                              |
| [11-openapi](11-openapi)                       | An OpenAPI 3.1 document and UI                                             |
| [12-lazy-modules](12-lazy-modules)             | Lazy-loaded modules                                                        |

## WebSockets and microservices

| Sample                                                 | What it shows                                             |
| ------------------------------------------------------ | --------------------------------------------------------- |
| [13-gateways](13-gateways)                             | A chat gateway with rooms, guards and validation          |
| [14-microservices-tcp](14-microservices-tcp)           | A TCP microservice called from an HTTP API                |
| [15-grpc](15-grpc)                                     | gRPC with unary, server-streaming and bidirectional calls |
| [16-microservices-redis](16-microservices-redis)       | The Redis transport, over pub/sub                         |
| [17-microservices-nats](17-microservices-nats)         | The NATS transport                                        |
| [18-microservices-mqtt](18-microservices-mqtt)         | The MQTT transport                                        |
| [19-microservices-kafka](19-microservices-kafka)       | The Kafka transport, with retries and a dead-letter topic |
| [20-microservices-rabbitmq](20-microservices-rabbitmq) | The RabbitMQ transport, with acknowledgements             |

## Data

| Sample                             | What it shows                          |
| ---------------------------------- | -------------------------------------- |
| [21-typeorm](21-typeorm)           | TypeORM on Postgres, with transactions |
| [22-mongoose](22-mongoose)         | Mongoose on MongoDB, with transactions |
| [23-prisma](23-prisma)             | Prisma on Postgres, with transactions  |
| [24-drizzle](24-drizzle)           | Drizzle on Postgres, with transactions |
| [25-sql](25-sql)                   | Bun's SQL client through `bunavel/sql` |
| [26-cache](26-cache)               | Caching in memory or Redis             |
| [27-redis-pubsub](27-redis-pubsub) | Redis pub/sub                          |

## GraphQL and security

| Sample                                                         | What it shows                                       |
| -------------------------------------------------------------- | --------------------------------------------------- |
| [28-graphql-code-first](28-graphql-code-first)                 | Code-first GraphQL with loaders and subscriptions   |
| [29-graphql-schema-first](29-graphql-schema-first)             | Schema-first GraphQL                                |
| [30-graphql-prisma](30-graphql-prisma)                         | GraphQL over Prisma                                 |
| [31-auth](31-auth)                                             | Accounts, roles and policies with Better Auth       |
| [32-sessions](32-sessions)                                     | Server-side sessions                                |
| [33-rate-limiting](33-rate-limiting)                           | Rate limits per IP and per API key                  |
| [34-security-headers-cors-csrf](34-security-headers-cors-csrf) | Security headers, CORS and CSRF together            |
| [35-encryption-and-hashing](35-encryption-and-hashing)         | Password hashing, field encryption and key rotation |

## Application

| Sample                             | What it shows                                            |
| ---------------------------------- | -------------------------------------------------------- |
| [36-queues](36-queues)             | Background jobs with BullMQ                              |
| [37-scheduling](37-scheduling)     | Cron, interval and timeout jobs                          |
| [38-events](38-events)             | In-process events with wildcards                         |
| [39-cqrs](39-cqrs)                 | Commands, queries, events, sagas and aggregates          |
| [40-mail](40-mail)                 | Email with templates and queued sending                  |
| [41-file-storage](41-file-storage) | Files on a local disk and S3                             |
| [42-i18n](42-i18n)                 | Translations, plurals and translated validation messages |
| [43-config](43-config)             | Typed, validated configuration                           |
| [44-logging](44-logging)           | Structured logging, request ids and redaction            |
| [45-telemetry](45-telemetry)       | Tracing and metrics                                      |

## Reliability and deployment

| Sample                                                 | What it shows                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------- |
| [46-transactional-outbox](46-transactional-outbox)     | A transactional outbox with retries and dead letters              |
| [47-webhooks](47-webhooks)                             | Sending and receiving signed webhooks                             |
| [48-idempotency-keys](48-idempotency-keys)             | Idempotency keys on unsafe routes                                 |
| [49-distributed-locks](49-distributed-locks)           | Locks, fencing tokens and leader election                         |
| [50-durable-workflows](50-durable-workflows)           | A durable workflow with retries, compensation, signals and timers |
| [51-resilience](51-resilience)                         | Retries, timeouts, circuit breakers and fallbacks                 |
| [52-health-checks](52-health-checks)                   | Liveness and readiness checks                                     |
| [53-inngest](53-inngest)                               | Inngest functions and their tests                                 |
| [54-single-file-executable](54-single-file-executable) | One binary with `bunavel build --compile`                         |
