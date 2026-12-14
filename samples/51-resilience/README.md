# 51 · Resilience

A forecast API in front of a flaky weather station. `ForecastClient` wraps the remote call in
`@Retry`, `@CircuitBreaker` and `@Timeout`, and the route answers with the last known forecast
through `@Fallback` when the station can't. The station is an in-process stand-in for a remote API
(`src/station/weather-station.ts`), with `PUT /station/faults` to make it fail, hang or go down.

## Run it

```sh
bun src/main.ts    # PORT defaults to 3000
bun test           # no services needed
```

## Try it

The output below is from a real run; `curl -i` headers are trimmed to the relevant ones.

A healthy station answers in one call:

```sh
$ curl localhost:3000/forecast/lagos
{"city":"lagos","tempC":15,"sky":"clear","at":"2026-12-14T14:17:26.084Z","stale":false}
```

Two failures in a row: `@Retry` (3 attempts, 50ms then 100ms apart, with jitter) rides them out, and
the breaker records all three attempts:

```sh
$ curl -X PUT localhost:3000/station/faults -H 'content-type: application/json' -d '{"failNext":2}'
{"failNext":2,"latencyMs":0,"down":false}

$ curl localhost:3000/forecast/oslo
{"city":"oslo","tempC":14,"sky":"clear","at":"2026-12-14T14:17:26.208Z","stale":false}

$ curl localhost:3000/station/breaker
{"state":"closed","calls":4,"failures":2,"retryAfterMs":0,"upstreamCalls":4,"abortedReads":0}

$ curl -X POST localhost:3000/station/breaker/reset   # 204, an empty window for the next step
```

A station that hangs: each attempt times out after 250ms, and its signal aborts the station's work
(`abortedReads` counts the reads stopped that way). With no cached forecast for Paris, the
`TimeoutError` is answered as a 504:

```sh
$ curl -X PUT localhost:3000/station/faults -H 'content-type: application/json' -d '{"latencyMs":1000}'
{"failNext":0,"latencyMs":1000,"down":false}

$ curl localhost:3000/forecast/paris
{"statusCode":504,"message":"Gateway Timeout","code":"TIMEOUT"}

$ curl localhost:3000/station/breaker
{"state":"closed","calls":3,"failures":3,"retryAfterMs":0,"upstreamCalls":7,"abortedReads":3}
```

A station that is down: Lagos has a cached forecast, so `@Fallback('lastKnown')` serves it, marked
stale. Berlin has none; its first failed attempt is the window's 4th failure, so the breaker opens,
the retries stop, and the open breaker is answered as a 503 with `Retry-After`. While it is open,
calls fail at once without reaching the station (`upstreamCalls` stays put):

```sh
$ curl -X POST localhost:3000/station/breaker/reset
$ curl -X PUT localhost:3000/station/faults -H 'content-type: application/json' -d '{"down":true}'
{"failNext":0,"latencyMs":0,"down":true}

$ curl localhost:3000/forecast/lagos
{"city":"lagos","tempC":15,"sky":"clear","at":"2026-12-14T14:17:26.084Z","stale":true}

$ curl localhost:3000/forecast/berlin
{"statusCode":503,"message":"Service Unavailable","code":"CIRCUIT_OPEN"}

$ curl -i localhost:3000/forecast/berlin
HTTP/1.1 503 Service Unavailable
Content-Type: application/json;charset=utf-8
retry-after: 10

{"statusCode":503,"message":"Service Unavailable","code":"CIRCUIT_OPEN"}

$ curl localhost:3000/station/breaker
{"state":"open","calls":0,"failures":0,"retryAfterMs":9927,"upstreamCalls":11,"abortedReads":3}
```

After `openDuration` (10s) the next call is let through as a probe; a success closes the breaker.
Here the station is fixed and the breaker reset by hand:

```sh
$ curl -X PUT localhost:3000/station/faults -H 'content-type: application/json' -d '{}'
{"failNext":0,"latencyMs":0,"down":false}

$ curl -X POST localhost:3000/station/breaker/reset
$ curl localhost:3000/forecast/berlin
{"city":"berlin","tempC":16,"sky":"clear","at":"2026-12-14T14:17:27.383Z","stale":false}
```

## Where to look

- `src/forecast/forecast.client.ts`: the stacked decorators, and the attempt's `AbortSignal` from
  `currentAttempt()`, passed on to the station.
- `src/forecast/forecast.controller.ts`: `@Fallback('lastKnown')`, called as `(error, ctx)`.
- `src/station/weather-station.ts`: `UpstreamError` carries a 5xx status, so it is retried and
  counted by the breaker (a 4xx would be neither).
- `src/station/station.controller.ts`: `ResilienceService.circuitBreaker(name)` for stats and reset.
- `test/forecast.client.test.ts`: the client tested on its own, with a broken station and
  `breaker.trip()`.

Docs: [Resilience](/docs/reliability/resilience), [Error mapping](/docs/http/error-mapping).
