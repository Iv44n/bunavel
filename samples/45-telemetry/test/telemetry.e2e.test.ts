import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Logger } from 'bunavel/logger';
import { captureLogs, testLoggerOptions, type LogCapture } from 'bunavel/logger/testing';
import { InMemorySpanExporter, SpanKind, SpanStatusCode, Telemetry } from 'bunavel/telemetry';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

// No collector: spans are kept in memory, and the Prometheus endpoint takes a free port.
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const TRACEPARENT = `00-${TRACE_ID}-00f067aa0ba902b7-01`;

describe('telemetry in the cats app', () => {
  let app: TestingModule;
  let logs: LogCapture;
  const spans = new InMemorySpanExporter();

  const flush = () => app.get(Telemetry).forceFlush();

  const scrape = async () => {
    const res = await fetch(`http://127.0.0.1:${app.get(Telemetry).metricsPort}/metrics`);

    expect(res.status).toBe(200);

    return res.text();
  };

  beforeAll(async () => {
    app = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          telemetry: {
            tracing: { exporter: spans },
            metrics: {
              prometheus: { port: 0, hostname: '127.0.0.1' },
              instrument: { runtime: false },
            },
          },
          logger: testLoggerOptions(),
        }),
      ],
    }).compile();
    await app.init();
    logs = captureLogs(app.get(Logger));
  });

  beforeEach(() => {
    spans.reset();
    logs.clear();
  });

  afterAll(() => app?.close());

  test('a request gets a SERVER span named after its route, with child spans nested', async () => {
    const body = await request(app).get('/cats/1').expect(200).json<{ traceId?: string }>();

    await flush();
    const server = spans.find('GET /cats/:id');
    const findOne = spans.find('CatsService.findOne');
    const db = spans.find('db.cats.find');

    expect(server?.kind).toBe(SpanKind.SERVER);
    expect(server?.attributes).toMatchObject({ 'http.route': '/cats/:id', 'url.path': '/cats/1' });
    expect(findOne?.parentSpanId).toBe(server?.spanId);
    expect(findOne?.attributes['cat.id']).toBe(1);
    expect(db?.parentSpanId).toBe(findOne?.spanId);
    expect(db?.attributes['db.system']).toBe('memory');
    expect(body.traceId).toBe(server?.traceId);
  });

  test('an incoming traceparent is continued, and log lines carry the trace ids', async () => {
    await request(app).get('/cats/2').set('traceparent', TRACEPARENT).expect(200);
    await flush();
    const server = spans.find('GET /cats/:id');
    const findOne = spans.find('CatsService.findOne');

    expect(server?.traceId).toBe(TRACE_ID);
    expect(server?.parentSpanId).toBe('00f067aa0ba902b7');
    expect(logs.find('cat loaded')?.fields).toMatchObject({
      traceId: TRACE_ID,
      spanId: findOne?.spanId,
    });
    expect(logs.find('GET /cats/2 200')?.fields.traceId).toBe(TRACE_ID);
  });

  test('a failed adoption marks its span with an event; the 4xx request span is not an error', async () => {
    await request(app).post('/cats/3/adopt').send({ adopter: 'Ann' }).expect(200);
    await request(app).post('/cats/3/adopt').send({ adopter: 'Bob' }).expect(409);
    await flush();
    const adopts = spans.spans.filter((s) => s.name === 'cats.adopt');
    const failed = adopts[1];

    expect(adopts).toHaveLength(2);
    expect(adopts[0]?.attributes['cats.channel']).toBe('web');
    expect(failed?.status.code).toBe(SpanStatusCode.ERROR);
    expect(failed?.events.map((e) => e.name)).toContain('adoption.rejected');
    expect(spans.spans.filter((s) => s.kind === SpanKind.SERVER).map((s) => s.status.code)).toEqual(
      [SpanStatusCode.UNSET, SpanStatusCode.UNSET],
    );
  });

  test('custom and automatic metrics on the Prometheus endpoint', async () => {
    await request(app).post('/cats/1/adopt').send({ adopter: 'Cy' }).expect(200);
    await request(app).get('/cats/99').expect(404);
    const text = await scrape();

    // cats 1 (tabby) and 3 (tabby) are adopted by now; cat 2 is still waiting.
    expect(text).toContain('# TYPE cats_adopted_total counter');
    expect(text).toContain('cats_adopted_total{breed="tabby"} 2');
    expect(text).toContain('cats_available 1');
    expect(text).toMatch(/cats_lookup_duration_seconds_count\{found="false"\} 1/);
    expect(text).toMatch(
      /http_server_request_duration_seconds_count\{http_request_method="GET",http_response_status_code="404",http_route="\/cats\/:id",url_scheme="http"\} 1/,
    );
  });
});
