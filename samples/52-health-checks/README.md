# 52 · Health checks

Liveness and readiness endpoints for an app that depends on Postgres and Redis. `HealthModule`
serves `GET /health/live` (checks nothing, so an outage doesn't get every pod restarted) and
`GET /health/ready` (runs `sqlCheck`, `redisCheck` and a custom maintenance indicator). A
`/status` endpoint of its own runs memory, disk and `custom()` checks through `HealthCheckService`.

## Run it

Start Postgres and Redis (or set `DATABASE_URL` and `REDIS_URL`; the defaults are
`postgres://bunavel:bunavel@localhost:5432/bunavel` and `redis://localhost:6379`), then:

```sh
bun src/main.ts    # PORT defaults to 3000
bun test           # the healthy-dependency tests need TEST_PG_URL and TEST_REDIS_URL
```

The connections use `verifyConnection: false`, so the app starts even while a dependency is down,
and readiness reports it. The tests with unreachable dependencies always run.

## Try it

The output below is from a real run, unedited except that `curl -i` headers are trimmed to the
relevant ones.

```sh
$ curl localhost:3000/health/live
{"status":"ok","info":{},"error":{},"details":{}}

$ curl localhost:3000/health/ready
{"status":"ok","info":{"database":{"status":"up"},"cache":{"status":"up"},"maintenance":{"enabled":false,"status":"up"}},"error":{},"details":{"database":{"status":"up"},"cache":{"status":"up"},"maintenance":{"enabled":false,"status":"up"}}}

$ curl localhost:3000/status
{"status":"ok","info":{"memory":{"heapUsed":4126839,"rss":25756344,"status":"up"},"disk":{"free":198586068992,"total":994662584320,"usedPercent":0.8003,"status":"up"},"uptime":{"seconds":2,"status":"up"}},"error":{},"details":{"memory":{"heapUsed":4126839,"rss":25756344,"status":"up"},"disk":{"free":198586068992,"total":994662584320,"usedPercent":0.8003,"status":"up"},"uptime":{"seconds":2,"status":"up"}}}
```

Take the instance out of rotation by hand. Readiness results are cached for a second
(`cacheTtl`), so the next probe after that sees it:

```sh
$ curl -X PUT localhost:3000/maintenance -H 'content-type: application/json' -d '{"enabled":true}'
{"enabled":true}

$ curl -i localhost:3000/health/ready
HTTP/1.1 503 Service Unavailable
Cache-Control: no-store
Content-Type: application/json;charset=utf-8

{"status":"error","info":{"database":{"status":"up"},"cache":{"status":"up"}},"error":{"maintenance":{"since":"2026-12-14T14:19:06.840Z","status":"down","message":"instance is in maintenance"}},"details":{"database":{"status":"up"},"cache":{"status":"up"},"maintenance":{"since":"2026-12-14T14:19:06.840Z","status":"down","message":"instance is in maintenance"}}}
```

With Redis not answering, its check is reported down at its 500ms timeout while liveness stays
200:

```sh
$ curl localhost:3000/health/ready
{"status":"error","info":{"database":{"status":"up"},"maintenance":{"enabled":false,"status":"up"}},"error":{"cache":{"status":"down","message":"timed out after 500ms"}},"details":{"database":{"status":"up"},"cache":{"status":"down","message":"timed out after 500ms"},"maintenance":{"enabled":false,"status":"up"}}}

$ curl -o /dev/null -w '%{http_code}\n' localhost:3000/health/live
200
```

On SIGTERM, readiness answers `shutting_down` (503) at once, while liveness stays 200. Started
with `SHUTDOWN_DELAY_MS=2000` (read at boot by `AppModule.forRoot()`), the app keeps serving for
two seconds after the signal, so load balancers notice before it stops:

```sh
$ kill -TERM <pid>
$ curl localhost:3000/health/ready
{"status":"shutting_down","info":{},"error":{},"details":{}}

$ curl localhost:3000/health/live
{"status":"ok","info":{},"error":{},"details":{}}
```

## Where to look

- `src/app.module.ts`: `HealthModule.forRoot({ checks, timeout, shutdownDelay })`, inside
  `AppModule.forRoot()` so the options are read at boot.
- `src/maintenance/maintenance.indicator.ts`: a `HealthIndicator` that finds a provider with
  `resolve()` and throws `HealthCheckError` with data (and reports down if the provider is missing).
- `src/status/status.controller.ts`: `HealthCheckService.respond()` with checks built once.
- `test/maintenance.indicator.test.ts`: an indicator tested through `health.check()`.
- `test/health.e2e.test.ts`: the shutdown test serves on a real port, since in-process `handle()`
  refuses requests once `close()` has started.

Docs: [Health checks](/docs/reliability/health-checks), [Deployment](/docs/deployment).
