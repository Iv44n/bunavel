# Contributing to bunavel

Thanks for helping. Bug reports, fixes, docs and new features are all welcome. For a large change,
open an issue first so we can agree on the approach before you write it.

Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Setup

You need [Bun](https://bun.com) (the version in `packageManager` in `package.json`).

```sh
bun install
bun run prisma:generate   # the Prisma suites' client, needed by bun test and bun run typecheck
```

## Checks

CI runs these four checks and the test suite, and a pull request must pass all of them:

```sh
bun run typecheck
bun run lint           # oxlint
bun run lint:padding   # eslint: blank lines between statements
bun run fmt:check      # bun fmt; run bun run fmt to fix
```

## Tests

Run a single file while you work, and the whole suite before you open a pull request:

```sh
bun test test/app.test.ts
bun test
```

Suites that need a real server skip unless its variable is set. To run them, start the service and set
its variable:

| Service             | Variable                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------ |
| Postgres            | `TEST_PG_URL`                                                                              |
| Redis               | `TEST_REDIS_URL`                                                                           |
| MySQL, MariaDB      | `TEST_MYSQL_URL`, `TEST_MARIADB_URL`                                                       |
| S3-compatible store | `TEST_S3_ENDPOINT`, `TEST_S3_BUCKET`, `TEST_S3_ACCESS_KEY_ID`, `TEST_S3_SECRET_ACCESS_KEY` |
| NATS                | `TEST_NATS_URL`                                                                            |
| RabbitMQ            | `TEST_RMQ_URL`, `TEST_RMQ_MANAGEMENT_URL`                                                  |
| Kafka               | `TEST_KAFKA_BROKERS`                                                                       |
| MQTT                | `TEST_MQTT_URL`                                                                            |
| MongoDB             | `TEST_MONGO_URL` (a replica set), `TEST_MONGO_STANDALONE_URL`                              |
| Inngest dev server  | `TEST_INNGEST_DEV_URL`                                                                     |

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) shows the images, ports and values CI uses.
`TEST_REQUIRE_SERVICES=1` turns a missing URL into a failure instead of a skip.

## Code layout

- Packages share a layout. Where a package has them: `decorators/` (usually one decorator per
  file), `interfaces/` (options and public shapes), `utils/` (one helper per file), a
  `<pkg>.constants.ts` file for tokens and metadata keys, and `index.ts` for the public exports.
- Keep files under about 300 lines. Split a large class into collaborators that own their own state.
- Code outside `packages/` and `test/` (samples, tutorials, bench, docs) imports from `bunavel` and
  its subpaths, never from `@bunavel/*`.
- Add or update tests and docs with the change.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):
  `type(scope): description`, for example `fix(http): answer 405 with Allow`. Types include `feat`,
  `fix`, `perf`, `refactor`, `test`, `docs`, `chore`, `build` and `ci`.
- Don't add `Co-Authored-By` or other attribution trailers.
- Keep each commit to one logical change, and explain the why in the body when it isn't obvious.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
