# @bunavel/telemetry

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

OpenTelemetry tracing and metrics without dependencies: spans for requests, messages, jobs and handlers, W3C trace context propagation, OTLP/HTTP export over `fetch`, samplers and Prometheus metrics. An optional bridge connects to `@opentelemetry/api`.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/telemetry`. Add `@opentelemetry/api` only if you use the bridge.

## Example

```ts
import { Injectable, Module } from 'bunavel';
import { Span, TelemetryModule, trace } from 'bunavel/telemetry';

@Injectable()
export class CatsService {
  @Span() // 'CatsService.findOne'
  async findOne(id: string) {
    trace.active()?.setAttribute('cat.id', id);
    return { id };
  }
}

@Module({
  imports: [
    TelemetryModule.forRoot({
      serviceName: 'cats', // else OTEL_SERVICE_NAME
      tracing: { exporter: { endpoint: 'http://collector:4318' } },
    }),
  ],
  providers: [CatsService],
})
export class AppModule {}
```

## Documentation

- [/docs/observability/tracing](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/observability/tracing.mdx)
- [/docs/observability/metrics](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/observability/metrics.mdx)

## License

MIT
