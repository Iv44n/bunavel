# Chirper on bunavel

The chirper benchmark app (10 authors, 200 chirps, a paginated feed and a detail route) written as a
bunavel app, so it can run in the [chirper benchmark harness](https://github.com/JLarky/laravel-framework-benchmarking-2026)
next to its other ports. It answers byte for byte like the harness's reference app, checked with
the conformance suite from [laravel-ts](https://github.com/JLarky/laravel-ts) (`conformance/`).

| Route                        | Queries                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `GET /api/v1/chirps?page=N`  | 3: `count(*)`, one page of 50 (`order by id desc`), authors `where id in (...)` |
| `GET /api/v1/chirps/{chirp}` | 2: the chirp, then its author                                                   |
| `GET /up`                    | none: 200, empty body                                                           |

Every query is a prepared statement through `bunavel/sql` (Bun's native MySQL client).

### What is not like-for-like

The SQL statements, query counts, schema (`datetime(6)` timestamps) and JSON bytes match the other
ports. The work around them does not. lts-bun and the Rust app go through an ORM: model hydration,
eager loading, a framework paginator, a connection lease per statement and diagnostics hooks
(query timing and listeners). This app writes its SQL by hand, runs it on the shared `Bun.SQL`
pool, and builds the page with a paginator in the app. Read its numbers as bunavel's HTTP, DI and
middleware stack plus Bun's SQL client, not as an ORM comparison.

## Layout

- `src/chirps/`: module, controller, service, repository and the length-aware paginator.
- `src/http/`: the error filter, the trusted-host check and the production error page
  (`error-page.css` is served unchanged, so the formatter skips it).
- `src/database/`: `DatabaseModule` (the pool) and an idempotent migrator (schema and seed).
- `src/app.module.ts`: the modules, and `cors()` with the production app's `Vary` on `/api/*`.
- `src/main.ts`: `serve` or `migrate [--force]`, the commands the harness runs. `serve` runs in
  `Bunavel.cluster()`, so `WEB_CONCURRENCY=N` starts N processes on the port.

Requests no route matches get bunavel's own 404 and 405 (with `Allow`). They reach the error filter
as exceptions, and it renders them like any other error. The filter rewrites the 405's `Allow`
(`GET, HEAD, OPTIONS`) to the production app's `GET,HEAD`, which the conformance fixtures check
byte for byte. A plain `OPTIONS` (not a CORS preflight) gets bunavel's 204 with `Allow`, where the
production app answers 200. The fixtures don't cover it and the benchmark doesn't send it.

## Environment

| Variable                                                          | Default                                       | Notes                                                          |
| ----------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| `DATABASE_URL`                                                    |                                               | `mysql://user:pass@host:3306/db`; else `DB_*`                  |
| `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD` | `127.0.0.1`, `3306`, `chirper`, `root`, empty |                                                                |
| `DB_MAX_CONNECTIONS`                                              | `10`                                          | Pool size; the harness sets 20                                 |
| `PORT`, `HOST`                                                    | `8000`, `0.0.0.0`                             |                                                                |
| `APP_ENV`                                                         | `production`                                  | Outside `local`/`testing`, `Host` must match `APP_URL`         |
| `APP_URL`                                                         | `http://localhost:$PORT`                      | Requests for another host get 400 `Bad request.`               |
| `WEB_CONCURRENCY`                                                 | `1`                                           | Processes, splitting `DB_MAX_CONNECTIONS`; Linux balances them |

## Conformance

```sh
git clone --depth 1 https://github.com/JLarky/laravel-ts /tmp/laravel-ts
docker run -d --name chirper-mysql -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=chirper \
  -p 127.0.0.1:33063:3306 mysql:8.4

cd bench/chirper   # after `bun install` at the repository root
export DATABASE_URL=mysql://root@127.0.0.1:33063/chirper APP_ENV=production APP_DEBUG=false
bun src/main.ts migrate --force
PORT=18003 HOST=127.0.0.1 APP_URL=http://127.0.0.1:18003 DB_MAX_CONNECTIONS=20 bun src/main.ts serve &

bun /tmp/laravel-ts/conformance/run.ts http://127.0.0.1:18003   # Summary: 26/26 passed
docker rm -f chirper-mysql
```

`bun test` in this directory runs the unit tests (paginator, error pages, `Allow`, pool size).

## Docker

The image builds from the repository root on `oven/bun:1.5.0`, the oldest Bun bunavel starts on, and
runs the TypeScript sources like the harness's `lts-bun` service. That service is on `oven/bun:1.4.5`:
move it to 1.5 too before comparing results, so every app runs on the same runtime. It copies only
`packages/` and this directory (see `Dockerfile.dockerignore`). The install links the workspace packages and installs no
third-party package, but it still needs the registry to resolve the manifests the packages' dev and
peer entries name. The install cache is removed in the same layer.

```sh
docker build -f bench/chirper/Dockerfile -t ltsbench-bunavel .
docker run --rm -e DATABASE_URL=... ltsbench-bunavel migrate --force
docker run -p 8000:8000 -e DATABASE_URL=... -e APP_URL=http://localhost:8000 ltsbench-bunavel
```

## In the benchmark harness

`harness.patch` adds a `bunavel` service to the harness, made against its commit
`f963174eeb65bb8105c82a43c93f7c8edbfdd763`. It changes no workload, k6 script or nginx setting:

- `bench-local/compose.yaml`: `bunavel-db` and `bunavel` in a `bunavel` profile, with lts-bun's
  placement (`*app`: CPU 0, 1 CPU, 4 GiB), environment (`*env`: `APP_ENV=production`,
  `APP_DEBUG=false`, `APP_URL=http://edge`, `DB_MAX_CONNECTIONS=20`, `PORT=8000`) and its own MySQL.
- `bench-local/compose.multicore.yaml`: `bunavel` on CPUs 0-3 with `WEB_CONCURRENCY=4`, as lts-bun.
- `bench-local/run.sh`: accepts `bunavel`, enables the profile, and builds the image from a bunavel
  checkout (`BUNAVEL_DIR`, an absolute path, default `./bunavel` in the harness root) with this
  Dockerfile. A relative `BUNAVEL_DIR` resolves against `bench-local/`.
- `.gitignore` and `bench-local/README.md`: the checkout directory and a paragraph on the service.

The added services:

```yaml
bunavel-db:
  <<: *db
  profiles: [bunavel]
bunavel:
  <<: *app
  profiles: [bunavel]
  image: ltsbench-bunavel
  build:
    context: ${BUNAVEL_DIR:-../bunavel}
    dockerfile: bench/chirper/Dockerfile
  depends_on:
    bunavel-db:
      condition: service_healthy
  environment:
    <<: *env
    DB_HOST: bunavel-db
    DATABASE_URL: mysql://chirper:localbench@bunavel-db:3306/chirper
```

Run it:

```sh
git clone https://github.com/JLarky/laravel-framework-benchmarking-2026 bench2026
cd bench2026
git checkout f963174eeb65bb8105c82a43c93f7c8edbfdd763   # or a later commit the patch applies to
git apply /path/to/bunavel/bench/chirper/harness.patch
git clone https://github.com/faithfulojebiyi/bunavel bunavel   # or an absolute BUNAVEL_DIR=/path/to/bunavel

SMOKE_DURATION=30s bench-local/run.sh bunavel steady   # harness check, 50 RPS for 30 s
bench-local/run.sh bunavel ramp                        # the full 1 -> 2,000 RPS ramp
MULTICORE=1 bench-local/run.sh bunavel ramp            # 4 cores, WEB_CONCURRENCY=4
APPS="laravel-rust lts-bun bunavel" bench-local/run-all.sh
```

`run.sh` needs Linux tools: `flock`, and GNU `date` (`%3N`) for the run's start and end stamps.
On macOS, put shims for both on `PATH` (a no-op `flock` when you run one benchmark at a time, and a
`date` that prints `new Date().toISOString()` for `%3N`). Use a Linux host for numbers you publish.
