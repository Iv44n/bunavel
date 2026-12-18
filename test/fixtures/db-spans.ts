// Apps for the database and Redis span tests: a TelemetryModule exporting to memory, with
// the modules under test, and helpers to read the spans back.
import { Bunavel, Module, type Application, type ModuleImport } from 'bunavel';
import { LoggerModule } from 'bunavel/logger';
import { testLoggerOptions } from 'bunavel/logger/testing';
import {
  InMemorySpanExporter,
  SpanKind,
  Telemetry,
  TelemetryModule,
  type SpanData,
  type TracingInstrumentation,
  type TracingOptions,
} from 'bunavel/telemetry';

const opened: Application[] = [];

export async function closeApps(): Promise<void> {
  for (const app of opened.splice(0).reverse()) await app.close().catch(() => {});
}

export interface SpanApp {
  app: Application;
  exporter: InMemorySpanExporter;
  /** Exports what has ended, then the client spans (database queries, Redis commands). */
  clientSpans(): Promise<SpanData[]>;
}

/**
 * An app with `imports` and a tracer (`instrument` options, and `skip`, `collapse` or `errors`
 * from `tracing`), plus a logger unless `logger: false`.
 */
export async function spanApp(
  imports: ModuleImport[],
  options: {
    instrument?: TracingInstrumentation;
    tracing?: Pick<TracingOptions, 'skip' | 'collapse' | 'errors'>;
    logger?: boolean;
    providers?: unknown[];
  } = {},
): Promise<SpanApp> {
  const exporter = new InMemorySpanExporter();

  @Module({
    imports: [
      ...(options.logger === false ? [] : [LoggerModule.forRoot(testLoggerOptions())]),
      TelemetryModule.forRoot({
        tracing: { ...options.tracing, exporter, instrument: options.instrument },
        metrics: false,
      }),
      ...imports,
    ],
    providers: (options.providers ?? []) as never[],
  })
  class SpanTestModule {}
  const app = await Bunavel.create(SpanTestModule);

  opened.push(app);
  await app.init();

  return {
    app,
    exporter,
    clientSpans: async () => {
      await app.get(Telemetry).forceFlush();

      return exporter.spans.filter((s) => s.kind === SpanKind.CLIENT);
    },
  };
}

/** An app with `imports` and no telemetry at all (a logger only, unless `logger: false`). */
export async function plainApp(
  imports: ModuleImport[],
  options: { logger?: boolean } = {},
): Promise<Application> {
  @Module({
    imports: [
      ...(options.logger === false ? [] : [LoggerModule.forRoot(testLoggerOptions())]),
      ...imports,
    ],
  })
  class PlainModule {}
  const app = await Bunavel.create(PlainModule);

  opened.push(app);
  await app.init();

  return app;
}
