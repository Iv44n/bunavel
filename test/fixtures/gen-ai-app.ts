// Boots an app with TelemetryModule and an in-memory span exporter for the GenAI tests.
import { Bunavel, Module, type Application } from 'bunavel';
import {
  InMemorySpanExporter,
  Metrics,
  SpanKind,
  Telemetry,
  TelemetryModule,
  trace,
  type GenAiOptions,
  type Sampler,
  type SpanData,
  type TracingOptions,
} from 'bunavel/telemetry';

/** Apps booted by a test, closed after it (see closeApps()). */
const opened: Application[] = [];

export async function closeApps(): Promise<void> {
  for (const app of opened.splice(0)) await app.close().catch(() => {});
}

/** `tracing`: more tracing options (`collapse`, `skip`). */
export async function boot(
  genAi?: GenAiOptions | boolean,
  sampler?: Sampler,
  tracing?: Pick<TracingOptions, 'collapse' | 'skip'>,
) {
  const exporter = new InMemorySpanExporter();

  @Module({
    imports: [
      TelemetryModule.forRoot({
        tracing: { exporter, sampler, ...tracing },
        metrics: { prometheus: false },
        genAi,
      }),
    ],
  })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();

  const telemetry = app.get(Telemetry);

  /** The client span, once ended (LLM calls end when their response is complete). */
  async function clientSpan(): Promise<SpanData> {
    for (let i = 0; i < 100; i++) {
      await telemetry.forceFlush();

      const span = exporter.spans.find((s) => s.kind === SpanKind.CLIENT);

      if (span) return span;

      await Bun.sleep(10);
    }

    throw new Error('no client span');
  }

  return { app, exporter, telemetry, clientSpan, metrics: app.get(Metrics) };
}

/** POSTs JSON to the fake through trace.fetch(). */
export const post = (base: string, path: string, body: unknown, init: RequestInit = {}) =>
  trace.fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  });
