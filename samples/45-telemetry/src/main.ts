import { Bunavel } from 'bunavel';
import { Telemetry } from 'bunavel/telemetry';
import { AppModule } from './app.module';
import { ConsoleSpanExporter } from './telemetry/console-span.exporter';

// With an OTLP endpoint variable set, spans go to that collector; otherwise they are printed to the
// console. `{}` lets the OTLP exporter read OTEL_EXPORTER_OTLP_TRACES_ENDPOINT (the full traces URL)
// or OTEL_EXPORTER_OTLP_ENDPOINT (the collector's base URL) itself.
const collector =
  process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
const app = await Bunavel.create(
  AppModule.forRoot({
    telemetry: {
      tracing: {
        exporter: collector ? {} : new ConsoleSpanExporter(),
        batch: { scheduledDelayMillis: 1000 },
      },
      // A Prometheus endpoint on a private port of its own, for the scraper only.
      metrics: {
        prometheus: { port: Number(process.env.METRICS_PORT ?? 9464), hostname: '127.0.0.1' },
      },
    },
  }),
);

app.enableShutdownHooks();
const server = await app.listen(Number(process.env.PORT ?? 3000));
const { metricsPort } = app.get(Telemetry);

console.log(`sample-45-telemetry listening on ${server.url}`);
console.log(`metrics at http://127.0.0.1:${metricsPort}/metrics`);
