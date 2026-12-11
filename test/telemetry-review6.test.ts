// Regressions from the sixth review: a credential at a span error text's 8 KB cut leaves no
// part behind, and a thrown null-prototype object doesn't break the span.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import { InMemorySpanExporter, Telemetry, TelemetryModule, trace } from 'bunavel/telemetry';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function traced() {
  const exporter = new InMemorySpanExporter();

  @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter } })] })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();

  return { app, exporter };
}

describe('span error texts', () => {
  test('a DSN straddling the 8 KB cut leaks no part of its password', async () => {
    const { app, exporter } = await traced();
    const message = `${'x'.repeat(8170)} postgres://admin:hunter2-secret-long@db:5432/app`;

    expect(() =>
      trace.startActiveSpan('cut', () => {
        throw new Error(message);
      }),
    ).toThrow();
    await app.get(Telemetry).forceFlush();
    const span = exporter.spans.find((s) => s.name === 'cut')!;
    const text = JSON.stringify({ events: span.events, status: span.status });

    expect(text).not.toContain('hunter2');
    expect(text).not.toMatch(/admin:h/);
  });

  test('a thrown null-prototype object ends the span with an error, no throw', async () => {
    const { app, exporter } = await traced();
    const odd = Object.create(null) as object;

    expect(() =>
      trace.startActiveSpan('odd', () => {
        throw odd;
      }),
    ).toThrow();
    await app.get(Telemetry).forceFlush();
    const span = exporter.spans.find((s) => s.name === 'odd')!;

    expect(span.status.code).toBe(2);
    expect(span.status.message).toBe('[object Object]');
  });
});
