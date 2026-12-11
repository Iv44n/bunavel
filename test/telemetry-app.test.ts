// TelemetryModule in an app, exporting to a fake OTLP collector: server spans from incoming
// trace context, log correlation, and child spans (CQRS, GraphQL, @Span, fetch).
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, start, TP, TRACE, apps, downstream } from './fixtures/telemetry-app';
import { Logger } from 'bunavel/logger';
import { captureLogs } from 'bunavel/logger/testing';
import { trace } from 'bunavel/telemetry';
import { gql } from './fixtures/graphql';
import { attr } from './fixtures/otlp-collector';

afterEach(cleanup);

describe('server spans', () => {
  test('a request continues the incoming trace: route name, attributes, log correlation', async () => {
    const { app, collector, flush } = await start();
    const logs = captureLogs(app.get(Logger));
    const res = await app.handle('/t/users/7', {
      headers: { traceparent: TP, 'user-agent': 'ua/1' },
    });
    const body = (await res.json()) as { active: { traceId: string; spanId: string } };

    await flush();
    const s = collector.span('GET /t/users/:id')!;

    expect(s.traceId).toBe(TRACE);
    expect(s.parentSpanId).toBe('00f067aa0ba902b7');
    expect(s.kind).toBe(2);
    expect(attr(s.attributes, 'http.route')).toBe('/t/users/:id');
    expect(attr(s.attributes, 'url.path')).toBe('/t/users/7');
    expect(attr(s.attributes, 'http.request.method')).toBe('GET');
    expect(attr(s.attributes, 'http.response.status_code')).toBe(200);
    expect(body.active).toMatchObject({ traceId: TRACE, spanId: s.spanId });
    const line = logs.find('loading')!;

    expect(line.fields).toMatchObject({ traceId: TRACE, spanId: s.spanId });
    expect(logs.find('GET /t/users/7 200')?.fields.traceId).toBe(TRACE);
    const resource = (collector.received[0]!.json!.resourceSpans as any[])[0].resource.attributes;

    expect(attr(resource, 'service.name')).toBe('tests');
    expect(attr(resource, 'telemetry.sdk.name')).toBe('bunavel');
  });

  test('an unhandled error: status ERROR with an exception event; 404s get a method-only name', async () => {
    const { app, collector, flush } = await start();

    await app.handle('/t/boom');
    await app.handle('/nowhere');
    await flush();
    const s = collector.span('GET /t/boom')!;

    expect(s.status.code).toBe(2);
    expect(s.events?.[0]?.name).toBe('exception');
    expect(attr(s.events?.[0]?.attributes, 'exception.message')).toBe('exploded');
    expect(attr(collector.span('GET')!.attributes, 'http.response.status_code')).toBe(404);
  });
});

describe('child spans', () => {
  test('@Span, startActiveSpan and CQRS commands nest under the request', async () => {
    const { app, collector, flush } = await start();

    await app.handle('/t/nested');
    await flush();
    const root = collector.span('GET /t/nested')!;
    const total = collector.span('Billing.total')!;
    const inner = collector.span('billing.inner')!;
    const cmd = collector.span('command Charge')!;

    expect(total.parentSpanId).toBe(root.spanId);
    expect(inner.parentSpanId).toBe(total.spanId);
    expect(attr(inner.attributes, 'n')).toBe(21);
    expect(cmd.parentSpanId).toBe(root.spanId);
    // Event handlers run outside the call's cancellation, not outside its trace.
    const event = collector.span('event Charged')!;

    expect(event.parentSpanId).toBe(cmd.spanId);
    expect(new Set([root, total, inner, cmd, event].map((s) => s.traceId)).size).toBe(1);
  });

  test('GraphQL operations', async () => {
    const { app, collector, flush } = await start();

    await gql(app, 'query Greet { hello(name: "Ada") }');
    await flush();
    const op = collector.span('query Greet')!;

    expect(attr(op.attributes, 'graphql.operation.name')).toBe('Greet');
    expect(op.parentSpanId).toBe(collector.span('POST /graphql')!.spanId);
  });

  test('trace.fetch: a client span, traceparent and the request id sent; the URL without its query', async () => {
    const { app, collector, flush } = await start();
    const res = await app.handle('/t/out');
    const got = (await res.json()) as { traceparent: string; rid: string };

    await flush();
    const client = collector.span('GET')!;

    expect(client.kind).toBe(3);
    expect(got.traceparent).toBe(`00-${client.traceId}-${client.spanId}-01`);
    expect(got.rid).toBe(res.headers.get('x-request-id')!);
    expect(client.parentSpanId).toBe(collector.span('GET /t/out')!.spanId);
    expect(attr(client.attributes, 'url.full')).toBe(`http://127.0.0.1:${downstream.port}/x`);
  });

  test("instrument.fetch: 'global' patches globalThis.fetch until close()", async () => {
    const original = globalThis.fetch;
    const { app, collector, flush } = await start({ tracing: { instrument: { fetch: 'global' } } });

    expect(globalThis.fetch).not.toBe(original);
    await trace.startActiveSpan('outer', () => fetch(`http://127.0.0.1:${downstream.port}/`));
    await flush();
    expect(collector.span('GET')?.parentSpanId).toBe(collector.span('outer')!.spanId);
    await apps.pop()!.close();
    expect(globalThis.fetch).toBe(original);
    void app;
  });
});
