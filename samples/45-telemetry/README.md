# 45-telemetry

A cats API instrumented with `TelemetryModule` from `bunavel/telemetry`. Every request gets a
SERVER span named after its route and continues an incoming W3C `traceparent`. `@Span()` and
`trace.startActiveSpan()` add child spans for the service and the repository. The service keeps
its own metrics: a counter, a histogram and an observable gauge. They sit next to the automatic
request metrics on a Prometheus endpoint served from a private port. With `LoggerModule` in the
app too, every log line carries `traceId` and `spanId`.

Docs: [Observability overview](/docs/observability/overview), [Tracing](/docs/observability/tracing)
and [Metrics](/docs/observability/metrics) (`docs/content/docs/observability/*.mdx`).

## Run

```sh
bun src/main.ts                                                    # spans printed to the console
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 bun src/main.ts  # spans sent to a collector
```

`PORT` defaults to 3000 and `METRICS_PORT` to 9464 (bound to 127.0.0.1). Without a collector,
`ConsoleSpanExporter` (`src/telemetry/console-span.exporter.ts`, a `SpanExporter` of a few lines)
prints each span when its batch is exported, about once a second. Setting
`OTEL_EXPORTER_OTLP_ENDPOINT` (the collector's base URL) or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`
(the full traces URL) sends them over OTLP instead.

## Try it

```sh
curl localhost:3000/cats/1
# {"id":1,"name":"Tom","breed":"tabby","adopted":false,"traceId":"6b1092146cc257cf8cce3bb7c92ad128"}

curl localhost:3000/cats/1 -H 'traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
# {"id":1,"name":"Tom","breed":"tabby","adopted":false,"traceId":"4bf92f3577b34da6a3ce929d0e0e4736"}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"adopter":"Ann"}'
# {"id":1,"name":"Tom","breed":"tabby","adopted":true}

curl -X POST localhost:3000/cats/1/adopt -H 'content-type: application/json' -d '{"adopter":"Bob"}'
# {"statusCode":409,"message":"Tom already has a home"}
```

The second request continued the caller's trace. The app printed these lines for it (log lines
first, then the spans when the batch was exported):

```text
14:57:35.381 INFO  [CatsService] cat loaded requestId=01a274d8-3212-7000-9fac-80c55efb63a2 traceId=4bf92f3577b34da6a3ce929d0e0e4736 spanId=ab9f986737d90b48 service=cats catId=1
14:57:35.381 INFO  [http] GET /cats/1 200 2.82ms requestId=01a274d8-3212-7000-9fac-80c55efb63a2 traceId=4bf92f3577b34da6a3ce929d0e0e4736 spanId=69bc5bdeb677c3d1 service=cats method=GET path=/cats/1 route=/cats/:id status=200 durationMs=2.82
span INTERNAL "db.cats.find" 2.52ms trace=4bf92f3577b34da6a3ce929d0e0e4736 id=4bdd9e3d133e9745 parent=ab9f986737d90b48
span INTERNAL "CatsService.findOne" 2.59ms trace=4bf92f3577b34da6a3ce929d0e0e4736 id=ab9f986737d90b48 parent=69bc5bdeb677c3d1
span SERVER "GET /cats/:id" 2.82ms trace=4bf92f3577b34da6a3ce929d0e0e4736 id=69bc5bdeb677c3d1 parent=00f067aa0ba902b7
```

The adoption's trace has `cats.adopt` (from `@Span('cats.adopt', ...)`) between the request span
and `CatsService.findOne`. In the second adoption that span is marked as an error and carries an
`adoption.rejected` event.

Scrape the metrics (shortened; the histogram buckets and runtime metrics are left out):

```sh
curl 127.0.0.1:9464/metrics
# http_server_request_duration_seconds_count{http_request_method="GET",http_response_status_code="200",http_route="/cats/:id",url_scheme="http"} 2
# http_server_request_duration_seconds_count{http_request_method="POST",http_response_status_code="200",http_route="/cats/:id/adopt",url_scheme="http"} 1
# http_server_request_duration_seconds_count{http_request_method="POST",http_response_status_code="409",http_route="/cats/:id/adopt",url_scheme="http"} 1
# # HELP cats_adopted_total Cats adopted.
# # TYPE cats_adopted_total counter
# cats_adopted_total{breed="tabby"} 1
# # HELP cats_lookup_duration_seconds Time to load one cat.
# # TYPE cats_lookup_duration_seconds histogram
# cats_lookup_duration_seconds_bucket{found="true",le="0.005"} 4
# cats_lookup_duration_seconds_sum{found="true"} 0.010452084000000014
# cats_lookup_duration_seconds_count{found="true"} 4
# # HELP cats_available Cats waiting for a home.
# # TYPE cats_available gauge
# cats_available 2
```

The request metric is labelled with the route template, not the raw path, so each route is one
series however many ids it is called with.

## Test

```sh
bun test
```

No collector or other service is needed. The e2e test exports spans to an
`InMemorySpanExporter` and puts the Prometheus endpoint on port 0 (read back from
`Telemetry.metricsPort`). It checks span names, kinds, attributes and nesting, the continued
`traceparent`, the trace ids on log lines, the error status and event of a failed adoption, and
the custom and automatic metrics in a real scrape. The unit tests call the service directly,
where `cats.adopt` becomes the root of its own trace, and run it with tracing and metrics off.
