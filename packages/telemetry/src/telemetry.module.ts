import { inject, Module, ModuleRef, type DynamicModule, type Token } from '@bunavel/core';
import { runDetached } from '@bunavel/core/internal';
import { OtelApiBridge } from './bridge/otel-api-bridge';
import { EXIT_FLUSH_MS } from './errors/errors.constants';
import { recordUnhandled } from './errors/record-unhandled';
import { watchUnhandledErrors } from './errors/unhandled-errors';
import { registerGenAi } from './gen-ai/match-endpoint';
import type { ResolvedTelemetryOptions } from './interfaces/resolved-telemetry-options.interface';
import type {
  TelemetryModuleAsyncOptions,
  TelemetryModuleOptions,
} from './interfaces/telemetry-module-options.interface';
import { registerTelemetry, Telemetry } from './telemetry';
import { TELEMETRY_OPTIONS, TELEMETRY_VERSION } from './telemetry.constants';
import { SpanObserver } from './trace/span-observer';
import { patchGlobalFetch } from './trace/traced-fetch';
import { MetricObserver } from './metrics/metric-observer';
import { Metrics } from './metrics/metrics';
import { MetricsMount, metricsResponse } from './metrics/metrics.mount';
import { registerRuntimeMetrics } from './metrics/runtime-metrics';
import { resolveOptions } from './utils/resolve-options';

/**
 * Hooks tracing into the app at boot: spans for its calls, `trace`/`@Span()` find its
 * tracer. On shutdown (late: other providers' hooks may still trace) it exports what's left.
 */
class TelemetryLifecycle {
  private readonly telemetry = inject(Telemetry);
  private readonly instrumentation = inject(ModuleRef).container.instrumentation;
  private readonly undo: Array<() => void> = [];

  private server: ReturnType<typeof Bun.serve> | undefined;

  constructor() {
    const { tracer, metrics } = this.telemetry;
    const { tracing, metrics: m, genAi } = this.telemetry.options;

    this.undo.push(registerTelemetry(this.instrumentation, this.telemetry));

    if (genAi)
      this.undo.push(
        registerGenAi(this.instrumentation, {
          genAi,
          metrics: metrics !== undefined && m?.ops.has('fetch') === true,
        }),
      );

    if (tracer && tracing) {
      this.undo.push(
        this.instrumentation.observe(
          new SpanObserver(tracer, tracing.ops, tracing.capture, tracing.clients),
        ),
      );

      if (tracing.globalFetch) this.undo.push(patchGlobalFetch());
    }

    if (metrics && m) {
      if (m.health) metrics.sources = this.instrumentation;

      if (m.ops.size > 0)
        this.undo.push(this.instrumentation.observe(new MetricObserver(metrics, m.ops)));

      if (m.runtime) this.undo.push(runDetached(() => registerRuntimeMetrics(metrics)));
    }
  }

  private exitFlush: Promise<void> | undefined;
  private bridgeFlush: Promise<void> | undefined;

  /**
   * Records the errors that escape to the process, from boot (not construction: a boot that
   * fails before it leaves no process listener behind).
   */
  private watchUnhandled(): void {
    const { tracer } = this.telemetry;
    const tracing = this.telemetry.options.tracing;

    if (!tracer || !tracing) return;

    const { exceptions, rejections } = tracing.errors.unhandled;

    if (!exceptions && !rejections) return;

    this.undo.push(
      watchUnhandledErrors(this.instrumentation, {
        exceptions,
        rejections,
        record: (error, origin, ownsExit) => {
          recordUnhandled(tracer, error, origin);
          this.exportNow();

          return ownsExit ? this.flushBeforeExit() : undefined;
        },
      }),
    );
  }

  /**
   * The export starts now, before the app's own handler (which may exit) runs: the batch
   * processor's next export, or, through the OpenTelemetry SDK bridge, its provider's
   * forceFlush() (one at a time, not awaited).
   */
  private exportNow(): void {
    const { processor, bridge } = this.telemetry;

    if (processor) {
      void processor.exportNow();

      return;
    }

    this.bridgeFlush ??= bridge
      ?.forceFlush(EXIT_FLUSH_MS)
      .finally(() => (this.bridgeFlush = undefined));
  }

  /**
   * bunavel ends the process on this error itself: the export already started gets until
   * EXIT_FLUSH_MS to finish, waited for before the exit. Spans only, one flush at a time.
   */
  private flushBeforeExit(): Promise<void> | undefined {
    if (this.exitFlush) return this.exitFlush;

    const { processor, bridge } = this.telemetry;
    // Through the OpenTelemetry SDK bridge, spans are in the SDK's pipeline: its provider's.
    // A flush started for an earlier error may predate this span: a fresh one follows it.
    // Through the collapse stage first: what it holds and its waiting summaries go too.
    const flush = processor
      ? this.telemetry.flushSpans(EXIT_FLUSH_MS, false)
      : bridge &&
        (this.bridgeFlush ?? Promise.resolve()).then(() => bridge.forceFlush(EXIT_FLUSH_MS));

    if (!flush) return undefined;

    return (this.exitFlush = flush.catch(() => {}).finally(() => (this.exitFlush = undefined)));
  }

  /** Starts the metric export and, if asked, the Prometheus endpoint on a port of its own. */
  onApplicationBootstrap(): void {
    const before = this.undo.length;

    try {
      this.watchUnhandled();
      this.startMetrics();
    } catch (error) {
      // A failed boot (the Prometheus port taken) leaves nothing hooked into the process.
      for (const undo of this.undo.splice(before).reverse()) undo();

      this.telemetry.reader?.stopTimer();

      throw error;
    }
  }

  private startMetrics(): void {
    // Detached: the timer and the server keep the async context they start in (init() run
    // inside a span or a request would parent every export and scrape to it).
    runDetached(() => {
      this.telemetry.reader?.start();
      const prometheus = this.telemetry.options.metrics?.prometheus;

      if (prometheus?.port === undefined) return;

      this.server = Bun.serve({
        port: prometheus.port,
        hostname: prometheus.hostname,
        fetch: (req) =>
          new URL(req.url).pathname === prometheus.path
            ? metricsResponse(this.telemetry)
            : new Response('Not Found', { status: 404 }),
      });
      this.telemetry.metricsPort = this.server.port;
    });
  }

  async onApplicationShutdown(): Promise<void> {
    for (const undo of this.undo.splice(0).reverse()) undo();

    await this.server?.stop(true);
    await this.telemetry.shutdown();
  }
}

/**
 * OpenTelemetry tracing (and metrics) without dependencies, global:
 *
 *   TelemetryModule.forRoot({ serviceName: 'orders' })   // OTEL_* variables apply too
 *
 * Requests, messages, jobs, scheduled runs, CQRS handlers and GraphQL operations get spans,
 * trace context propagates over HTTP and every microservice transport, spans are exported
 * over OTLP/HTTP, and log lines carry `traceId`/`spanId`.
 */
@Module({})
export class TelemetryModule {
  static forRoot(options: TelemetryModuleOptions = {}): DynamicModule {
    // Resolved now (OTEL_* variables included), so a bad option fails where forRoot() is called.
    const resolved = resolveOptions(options);

    return TelemetryModule.build({ useFactory: () => resolved });
  }

  static forRootAsync(options: TelemetryModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => TelemetryModuleOptions | Promise<TelemetryModuleOptions>;

    return {
      ...TelemetryModule.build({
        inject: options.inject,
        useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
      }),
      imports: options.imports,
    };
  }

  private static build(factory: {
    useFactory: (...deps: never[]) => ResolvedTelemetryOptions | Promise<ResolvedTelemetryOptions>;
    inject?: Token[];
  }): DynamicModule {
    return {
      module: TelemetryModule,
      global: true,
      providers: [
        { provide: TELEMETRY_OPTIONS, ...factory },
        {
          provide: Telemetry,
          inject: [TELEMETRY_OPTIONS],
          useFactory: async (options: ResolvedTelemetryOptions) => {
            const api = options.tracing?.openTelemetryApi;
            const bridge = api ? await OtelApiBridge.load(api, TELEMETRY_VERSION) : undefined;

            return new Telemetry(options, bridge);
          },
        },
        {
          provide: Metrics,
          inject: [Telemetry],
          // Instruments that record nothing when metrics are off, so code needn't check.
          useFactory: (telemetry: Telemetry) => telemetry.metrics ?? new Metrics(1),
        },
        TelemetryLifecycle,
        MetricsMount,
      ],
      exports: [Telemetry, Metrics, TELEMETRY_OPTIONS],
    };
  }
}
