import { inject, Module, ModuleRef, type DynamicModule, type Token } from '@bunavel/core';
import { OtelApiBridge } from './bridge/otel-api-bridge';
import type { ResolvedTelemetryOptions } from './interfaces/resolved-telemetry-options.interface';
import type {
  TelemetryModuleAsyncOptions,
  TelemetryModuleOptions,
} from './interfaces/telemetry-module-options.interface';
import { registerTelemetry, Telemetry } from './telemetry';
import { TELEMETRY_OPTIONS, TELEMETRY_VERSION } from './telemetry.constants';
import { SpanObserver } from './trace/span-observer';
import { patchGlobalFetch } from './trace/traced-fetch';
import { resolveOptions } from './utils/resolve-options';

/**
 * Hooks tracing into the app at boot: spans for its calls, `trace`/`@Span()` find its
 * tracer. On shutdown (late: other providers' hooks may still trace) it exports what's left.
 */
class TelemetryLifecycle {
  private readonly telemetry = inject(Telemetry);
  private readonly instrumentation = inject(ModuleRef).container.instrumentation;
  private readonly undo: Array<() => void> = [];

  constructor() {
    const { tracer } = this.telemetry;
    const tracing = this.telemetry.options.tracing;
    if (!tracer || !tracing) return;
    this.undo.push(registerTelemetry(this.instrumentation, this.telemetry));
    this.undo.push(this.instrumentation.observe(new SpanObserver(tracer, tracing.ops)));
    if (tracing.globalFetch) this.undo.push(patchGlobalFetch());
  }

  async onApplicationShutdown(): Promise<void> {
    for (const undo of this.undo.splice(0).reverse()) undo();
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
        TelemetryLifecycle,
      ],
      exports: [Telemetry, TELEMETRY_OPTIONS],
    };
  }
}
