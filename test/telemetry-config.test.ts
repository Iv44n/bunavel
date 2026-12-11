// TelemetryModule's sampling and configuration (OTEL_* variables), the flush on close(), a
// custom exporter, and the @opentelemetry/api bridge.
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, start, TP, TRACE, apps } from './fixtures/telemetry-app';
import { Logger } from 'bunavel/logger';
import { captureLogs } from 'bunavel/logger/testing';
import { alwaysOff, InMemorySpanExporter, Telemetry } from 'bunavel/telemetry';
import { attr, OtlpCollector, waitFor } from './fixtures/otlp-collector';

afterEach(cleanup);

describe('sampling and configuration', () => {
  test('sampled out: nothing exported, the context still propagates unsampled', async () => {
    const { app, collector, flush } = await start({ tracing: { sampler: alwaysOff } });
    const got = (await (await app.handle('/t/out')).json()) as { traceparent: string };

    await flush();
    expect(collector.spans()).toHaveLength(0);
    expect(got.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
    // An incoming trace continues, unsampled, in what is sent on and in log lines.
    const logs = captureLogs(app.get(Logger));
    const res = await app.handle('/t/out', { headers: { traceparent: TP } });
    const next = ((await res.json()) as { traceparent: string }).traceparent;

    expect(next).toStartWith(`00-${TRACE}-`);
    expect(next).toEndWith('-00');
    expect(logs.find('GET /t/out 200')?.fields.traceId).toBe(TRACE);
    const users = await app.handle('/t/users/1', { headers: { traceparent: TP } });

    expect(((await users.json()) as { active: { traceId: string } }).active.traceId).toBe(TRACE);
  });

  test('OTEL_* variables: endpoint, headers, service name, resource, sampler', async () => {
    const collector = new OtlpCollector().start();
    const saved = { ...process.env };

    Object.assign(process.env, {
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
      OTEL_EXPORTER_OTLP_HEADERS: 'x-api-key=secret%20key',
      OTEL_SERVICE_NAME: 'from-env',
      OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=test,team=core',
      OTEL_TRACES_SAMPLER: 'parentbased_always_on',
    });

    try {
      const { app, flush } = await start(
        { serviceName: undefined, tracing: { batch: { scheduledDelayMillis: 60_000 } } },
        { collector },
      );

      await app.handle('/t/users/1');
      await flush();
      const req = collector.received[0]!;

      expect(req.headers.get('x-api-key')).toBe('secret key');
      const resource = (req.json!.resourceSpans as any[])[0].resource.attributes;

      expect(attr(resource, 'service.name')).toBe('from-env');
      expect(attr(resource, 'deployment.environment')).toBe('test');
    } finally {
      process.env = saved;
    }
  });

  test('OTEL_SDK_DISABLED turns tracing off', async () => {
    process.env.OTEL_SDK_DISABLED = 'true';

    try {
      const { app } = await start();

      expect(app.get(Telemetry).tracer).toBeUndefined();
    } finally {
      delete process.env.OTEL_SDK_DISABLED;
    }
  });
});

describe('lifecycle and interop', () => {
  test('close() exports what is left', async () => {
    const { app, collector } = await start();

    await app.handle('/t/users/2');
    expect(collector.spans()).toHaveLength(0);
    await apps.pop()!.close();
    await waitFor(() => collector.spans().length === 1);
    void app;
  });

  test('a custom exporter', async () => {
    const exporter = new InMemorySpanExporter();
    const { app, flush } = await start({ tracing: { exporter } });

    await app.handle('/t/users/3');
    await flush();
    expect(exporter.find('GET /t/users/:id')?.attributes['http.route']).toBe('/t/users/:id');
  });

  test('the @opentelemetry/api bridge: spans start and end in the SDK, with its ids', async () => {
    const started: Array<{
      name: string;
      options: any;
      parent: unknown;
      ended?: unknown;
      attrs?: unknown;
    }> = [];
    let n = 0;
    const api = {
      ROOT_CONTEXT: { root: true },
      trace: {
        getTracerProvider: () => ({}),
        setSpanContext: (_ctx: unknown, sc: object) => ({ parent: sc }),
        getTracer: () => ({
          startSpan(name: string, options: object, parent: unknown) {
            const rec: (typeof started)[number] = { name, options, parent };

            started.push(rec);
            const spanId = (++n).toString(16).padStart(16, '0');

            return {
              spanContext: () => ({ traceId: TRACE, spanId, traceFlags: 1 }),
              isRecording: () => true,
              setAttributes: (a: unknown) => void (rec.attrs = a),
              addEvent() {},
              setStatus() {},
              updateName() {},
              end: (t: unknown) => void (rec.ended = t),
            };
          },
        }),
      },
    };
    const exporter = new InMemorySpanExporter();
    const { app } = await start({ tracing: { exporter, openTelemetryApi: api } });

    await app.handle('/t/nested', { headers: { traceparent: TP } });
    expect(exporter.spans).toHaveLength(0);
    const root = started.find((s) => s.name === 'GET /t/nested')!;

    expect(root.options.kind).toBe(1); // the API's SERVER
    expect((root.parent as { parent: { spanId: string } }).parent.spanId).toBe('00f067aa0ba902b7');
    const total = started.find((s) => s.name === 'Billing.total')!;

    expect((total.parent as { parent: { spanId: string } }).parent.spanId).toBe('0000000000000001');
    expect(started.every((s) => Array.isArray(s.ended))).toBe(true);
  });
});
