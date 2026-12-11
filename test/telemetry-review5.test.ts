// Regressions from the fifth review: credentials in error messages and stacks are stripped
// from a span's exception event and status before export.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { InMemorySpanExporter, Telemetry, TelemetryModule, trace } from 'bunavel/telemetry';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

describe('error texts on spans', () => {
  test('exception.message, exception.stacktrace and the status message are redacted', async () => {
    const exporter = new InMemorySpanExporter();

    @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter } })] })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();
    const error = new Error(
      'connect to postgres://admin:hunter2secret@db:5432/app failed, token=abc123SECRET',
    );

    expect(() =>
      trace.startActiveSpan('db', () => {
        throw error;
      }),
    ).toThrow();
    await app.get(Telemetry).forceFlush();
    const span = exporter.spans.find((s) => s.name === 'db')!;
    const text = JSON.stringify({ events: span.events, status: span.status });

    expect(text).not.toContain('hunter2secret');
    expect(text).not.toContain('abc123SECRET');
    expect(text).toContain('db:5432'); // the host is kept
    expect(span.status.message).toContain('[redacted]');
  });
});
