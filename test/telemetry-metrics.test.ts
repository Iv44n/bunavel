// An app's automatic metrics (HTTP, messages, CQRS, runtime, health) on
// /metrics, which itself stays out of access logs and traces.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, inject, Module, type Application } from 'bunavel';
import {
  Command,
  CommandBus,
  CommandHandler,
  CqrsModule,
  type ICommandHandler,
} from 'bunavel/cqrs';
import { custom, HealthModule } from 'bunavel/health';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { ClientsModule, injectClient, MessagePattern, Transport } from 'bunavel/microservices';
import {
  InMemorySpanExporter,
  Metrics,
  Telemetry,
  TelemetryModule,
  type MetricsOptions,
} from 'bunavel/telemetry';
import { OtlpCollector, waitFor } from './fixtures/otlp-collector';

const apps: Application[] = [];
const stops: Array<() => unknown> = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();

  for (const stop of stops.splice(0)) await stop();
});

class Ping extends Command<string> {}
@CommandHandler(Ping)
class PingHandler implements ICommandHandler<Ping> {
  execute() {
    return 'pong';
  }
}

@Controller()
class MathHandlers {
  @MessagePattern('sum')
  sum(values: number[]) {
    return values.reduce((a, b) => a + b, 0);
  }
}

@Controller('/m')
class MetricsRoutes {
  private readonly commands = inject(CommandBus);
  private readonly math = injectClient('MATH');
  private readonly orders = inject(Metrics).counter('orders.placed', {
    description: 'Orders placed.',
  });

  @Get('/users/:id')
  user() {
    this.orders.add(1, { region: 'eu' });

    return { ok: true };
  }
  @Get('/fail')
  fail() {
    throw new Error('nope');
  }
  @Get('/cmd')
  cmd() {
    return this.commands.execute(new Ping());
  }
  @Get('/sum')
  async sum() {
    return { sum: await this.math.send('sum', [1, 2]) };
  }
}

let healthy = true;

async function start(metrics: MetricsOptions = {}, spans?: InMemorySpanExporter) {
  const bus = `metrics-${crypto.randomUUID().slice(0, 8)}`;

  @Module({
    imports: [
      TelemetryModule.forRoot({
        serviceName: 'm',
        tracing: spans ? { exporter: spans } : false,
        metrics,
      }),
      LoggerModule.forRoot(testLoggerOptions()),
      CqrsModule.forRoot(),
      HealthModule.forRoot({
        logger: false as never,
        cacheTtl: 0,
        checks: [custom('db', () => (healthy ? {} : Promise.reject(new Error('down'))))],
      }),
      ClientsModule.register([
        { name: 'MATH', transport: Transport.IN_PROCESS, options: { name: bus } },
      ]),
    ],
    controllers: [MetricsRoutes, MathHandlers],
    providers: [PingHandler],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  app.connectMicroservice({ transport: Transport.IN_PROCESS, options: { name: bus } });
  await app.startAllMicroservices();

  return app;
}

describe('an app on /metrics', () => {
  test('HTTP, messages, CQRS, custom, runtime and health metrics; the scrape itself not observed', async () => {
    const spans = new InMemorySpanExporter();
    const app = await start({ prometheus: true }, spans);
    const logs = captureLogs(app.get(Logger));

    await app.handle('/m/users/1');
    await app.handle('/m/users/2');
    await app.handle('/m/fail');
    await app.handle('/m/cmd');
    await app.handle('/m/sum');
    const res = await app.handle('/metrics');

    expect(res.headers.get('content-type')).toContain('text/plain; version=0.0.4');
    const text = await res.text();

    // Labels in sorted key order (a series doesn't depend on the order attributes were given).
    expect(text).toMatch(
      /http_server_request_duration_seconds_count\{http_request_method="GET",http_response_status_code="200",http_route="\/m\/users\/:id",url_scheme="http"\} 2/,
    );
    expect(text).toMatch(
      /http_server_request_duration_seconds_count\{error_type="Error"[^}]*http_response_status_code="500"[^}]*\} 1/,
    );
    expect(text).toMatch(
      /http_server_active_requests\{http_request_method="GET",url_scheme="http"\} 0/,
    );
    expect(text).toMatch(
      /messaging_process_duration_seconds_count\{bunavel_outcome="ok",messaging_destination_name="sum",messaging_operation_type="process",messaging_system="in_process"\} 1/,
    );
    expect(text).toMatch(
      /messaging_client_operation_duration_seconds_count\{[^}]*messaging_system="in_process"\} 1/,
    );
    expect(text).toMatch(
      /bunavel_handler_duration_seconds_count\{bunavel_handler_kind="command",bunavel_handler_name="Ping",bunavel_outcome="ok"\} 1/,
    );
    expect(text).toContain('orders_placed_total{region="eu"} 2');
    expect(text).toMatch(/nodejs_eventloop_delay_p99_seconds \d/);
    expect(text).toMatch(/process_memory_usage_bytes \d+/);
    expect(text).toContain('health_status 1');
    expect(text).toContain('health_check_status{health_check_name="db"} 1');
    // The scrape: no access line, no span, no request metric.
    await app.handle('/metrics');
    expect(logs.find('/metrics')).toBeUndefined();
    await app.get(Telemetry).forceFlush();
    expect(spans.spans.some((s) => s.name.includes('metrics'))).toBe(false);
    expect(await (await app.handle('/metrics')).text()).not.toContain('http_route="/metrics"');
    healthy = false;
    expect(await (await app.handle('/metrics')).text()).toContain(
      'health_check_status{health_check_name="db"} 0',
    );
    healthy = true;
  });

  test('a custom path, a port of its own, or none', async () => {
    const a = await start({ prometheus: { path: '/_prom' } });

    expect((await a.handle('/_prom')).status).toBe(200);
    expect((await a.handle('/metrics')).status).toBe(404);
    const b = await start({ prometheus: { port: 0, hostname: '127.0.0.1' } });

    await b.init();
    const port = b.get(Telemetry).metricsPort;
    const scraped = await fetch(`http://127.0.0.1:${port}/metrics`);

    expect(await scraped.text()).toContain('process_uptime_seconds');
    expect((await b.handle('/metrics')).status).toBe(404);
    const c = await start({ prometheus: false });

    expect((await c.handle('/metrics')).status).toBe(404);
    // Off unless asked for: the endpoint has no authentication.
    const d = await start({});

    expect((await d.handle('/metrics')).status).toBe(404);
  });

  test('OTLP metrics on an interval, and once more on close()', async () => {
    const collector = new OtlpCollector().start();

    stops.push(() => collector.stop());
    const app = await start({
      exporter: { endpoint: collector.url },
      interval: 50,
      prometheus: false,
    });

    await app.init();
    await app.handle('/m/users/1');
    await waitFor(() => collector.received.length > 0);
    const n = collector.received.length;

    await apps.pop()!.close();
    expect(collector.received.length).toBe(n + 1);
    const last = collector.received.at(-1)!;

    expect(last.path).toBe('/v1/metrics');
    const names = ((last.json!.resourceMetrics as any[])[0].scopeMetrics[0].metrics as any[]).map(
      (m) => m.name,
    );

    expect(names).toContain('http.server.request.duration');
  });
});
