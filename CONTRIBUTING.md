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

`tsc` is TypeScript 7 (the `@typescript/native` alias in `package.json`). The `typescript` name
points at `@typescript/typescript6`, which carries the TypeScript 6 API, because typescript-eslint
(used by `lint:padding`) doesn't support TypeScript 7 yet. Once it does, make `typescript` the 7.x
package again and remove the alias. `bun run typecheck` also runs `tsc6` over the repo, and the pack
test type-checks an app against the packed sources with both, because users' own compilers check
bunavel's shipped `.ts` files.

The `typescript` package here has no `tsserver`, so an editor's "Use Workspace Version" can't start
from it. Use TypeScript 7's editor support (the TypeScript 7 extension in VS Code), or your editor's
bundled TypeScript.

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

## Releasing

1. Set the new version in `packages/bunavel/package.json`.
2. Move the changes under `## [Unreleased]` in `CHANGELOG.md` to a `## [x.y.z] - YYYY-MM-DD`
   section, and add its compare link at the bottom.
3. Commit and push to `main`, and wait for CI to pass.
4. Tag that commit and push the tag: `git tag vx.y.z && git push origin vx.y.z`.

The Release workflow checks that the tag matches the version, runs the pack tests, publishes
`bunavel` to npm with provenance through npm trusted publishing, and creates the GitHub release from
the changelog section. A version with a prerelease part, such as `0.2.0-beta.1`, is published
under the `next` dist-tag and marked as a prerelease.

The workflow publishes through npm trusted publishing, configured on npmjs.com for this repository
and `release.yml`, with direct `npm publish` allowed. Prefer pushing the tag to publishing by hand:
only the workflow's publish carries provenance, and a version can't be published twice.

A version already on npm (published by hand, or by an earlier run) isn't published again, as long
as it is the byte-identical tarball the tagged commit builds and its dist-tag (`latest` or `next`)
points at it; otherwise the run fails. A GitHub release that already exists is left as it is, so a
failed run can be re-run (a re-run uses the workflow file of the tagged commit).
