import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, inject, type Application } from 'bunavel';
import { HttpClient, HttpClientModule } from 'bunavel/http-client';
import { Telemetry, TelemetryModule, type TelemetryModuleOptions } from 'bunavel/telemetry';
import { base, resetServer } from './fixtures/http-client-server';
import { OtlpCollector, attr } from './fixtures/otlp-collector';

const apps: Application[] = [];
const collectors: OtlpCollector[] = [];

beforeEach(resetServer);
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();

  while (collectors.length) await collectors.pop()!.stop();
});

@Controller('/t')
class OutController {
  private readonly http = inject(HttpClient);

  @Get('/out')
  async out() {
    return (await this.http.get<{ traceparent: string }>('/echo?secret=1')).data;
  }

  @Get('/flaky')
  async flaky() {
    return (await this.http.get('/flaky', { query: { ok: 2 } })).data;
  }
}

async function start(tracing: Record<string, unknown> = {}) {
  const collector = new OtlpCollector().start();

  collectors.push(collector);
  @Module({
    imports: [
      TelemetryModule.forRoot({
        serviceName: 'tests',
        tracing: {
          exporter: { endpoint: collector.url },
          batch: { scheduledDelayMillis: 60_000 },
          ...tracing,
        },
      } as TelemetryModuleOptions),
      HttpClientModule.forRoot({
        baseUrl: base,
        retry: { attempts: 3, backoff: { delay: 1, jitter: 'none' } },
      }),
    ],
    controllers: [OutController],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return { app, collector, flush: () => app.get(Telemetry).forceFlush() };
}

describe('HttpClient under TelemetryModule', () => {
  test('a CLIENT span per request, its traceparent sent, the URL without its query', async () => {
    const { app, collector, flush } = await start();
    const got = (await (await app.handle('/t/out')).json()) as { traceparent: string };

    await flush();
    const client = collector.span('GET')!;

    expect(client.kind).toBe(3);
    expect(got.traceparent).toBe(`00-${client.traceId}-${client.spanId}-01`);
    expect(client.parentSpanId).toBe(collector.span('GET /t/out')!.spanId);
    expect(attr(client.attributes, 'url.full')).toBe(`${base}/echo`);
    expect(attr(client.attributes, 'http.response.status_code')).toBe(200);
  });

  test('one span per attempt, retries counted with http.request.resend_count', async () => {
    const { app, collector, flush } = await start();

    expect((await app.handle('/t/flaky')).status).toBe(200);
    await flush();
    const spans = collector.spans().filter((s) => s.name === 'GET');

    expect(spans.map((s) => attr(s.attributes, 'http.request.resend_count'))).toEqual([
      undefined,
      1,
    ]);
  });

  test("with fetch: 'global', still one span per attempt", async () => {
    const { app, collector, flush } = await start({ instrument: { fetch: 'global' } });
    const got = (await (await app.handle('/t/out')).json()) as { traceparent: string };

    await flush();
    const spans = collector.spans().filter((s) => s.name === 'GET');

    expect(spans).toHaveLength(1);
    expect(got.traceparent).toContain(spans[0]!.spanId);
  });

  test('outside a TelemetryModule app, no traceparent is sent', async () => {
    const http = new HttpClient({ baseUrl: base });

    expect((await http.get<{ traceparent: string | null }>('/echo')).data.traceparent).toBeNull();
  });
});
