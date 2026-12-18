// tracing.skip: spans dropped as they start (a health check, OPTIONS requests), with every span
// under them, while the context still propagates, unsampled.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Ctx } from 'bunavel';
import {
  alwaysOn,
  InMemorySpanExporter,
  SpanKind,
  Telemetry,
  TelemetryModule,
  trace,
  type Sampler,
  type SpanSkipRule,
} from 'bunavel/telemetry';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const TP = `00-${TRACE}-00f067aa0ba902b7-01`;
const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

@Controller()
class Routes {
  @Get('/health')
  health() {
    trace.startActiveSpan('health.db', () => {
      trace.startActiveSpan('health.db.ping', () => {});
    });

    return { ok: true, context: trace.activeContext() };
  }

  @Get('/users/:id')
  user(ctx: Ctx<'/users/:id'>) {
    trace.startActiveSpan('db.query', () => {}, { attributes: { 'db.query.text': 'SELECT 1' } });
    trace.startActiveSpan('db.query', () => {}, {
      attributes: { 'db.query.text': 'SELECT * FROM users WHERE id = $1' },
    });

    return { id: ctx.params.id };
  }
}

async function traced(skip: SpanSkipRule | SpanSkipRule[], sampler?: Sampler) {
  const exporter = new InMemorySpanExporter();

  @Module({
    imports: [TelemetryModule.forRoot({ tracing: { exporter, skip, sampler }, metrics: false })],
    controllers: [Routes],
  })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();
  const telemetry = app.get(Telemetry);

  return { app, exporter, telemetry, flush: () => telemetry.forceFlush() };
}

const names = (e: InMemorySpanExporter) => e.spans.map((s) => s.name).sort();

describe('skip rules', () => {
  test('a route rule drops the request and every span under it', async () => {
    const { app, exporter, telemetry, flush } = await traced({ route: '/health' });

    await app.handle('/health');
    await app.handle('/users/7');
    await flush();

    expect(names(exporter)).toEqual(['GET /users/:id', 'db.query', 'db.query']);
    expect(telemetry.stats).toMatchObject({ skipped: 1, exported: 3 });
  });

  test('a skipped request keeps its trace id and propagates unsampled', async () => {
    const { app, flush } = await traced({ route: /^\/health/ });
    const res = await app.handle('/health', { headers: { traceparent: TP } });
    const body = (await res.json()) as { context: { traceId: string; traceFlags: number } };

    await flush();
    expect(body.context).toMatchObject({ traceId: TRACE, traceFlags: 0 });
  });

  test('children of a skipped span are skipped whatever the sampler says', async () => {
    const { app, exporter, flush } = await traced({ route: '/health' }, alwaysOn);

    await app.handle('/health');
    await flush();

    expect(exporter.spans).toHaveLength(0);
  });

  test("a span another app's tracer starts under a skipped span is skipped too", async () => {
    // App B has no rules and samples everything: it still never exports an orphan.
    const a = await traced({ name: /^noisy/ });
    const b = await traced([], alwaysOn);
    const tracerA = a.telemetry.tracer!;
    const tracerB = b.telemetry.tracer!;
    const root = tracerA.startSpan('handler', SpanKind.SERVER, undefined);
    const noisy = tracerA.startSpan('noisy.poll', SpanKind.INTERNAL, root.spanContext());
    const child = tracerB.startSpan('b.work', SpanKind.INTERNAL, noisy.spanContext());
    const grandchild = tracerB.startSpan('b.deeper', SpanKind.INTERNAL, child.spanContext());

    expect(child.isRecording()).toBe(false);
    grandchild.end();
    child.end();
    noisy.end();
    root.end();
    await a.flush();
    await b.flush();

    expect(names(a.exporter)).toEqual(['handler']);
    expect(b.exporter.spans).toHaveLength(0);
    // Inherited skips are not counted, in either app.
    expect(a.telemetry.stats.skipped).toBe(1);
    expect(b.telemetry.stats.skipped).toBe(0);
  });

  test('a method rule drops OPTIONS requests, case-insensitively', async () => {
    const { app, exporter, flush } = await traced({ method: ['options', 'HEAD'] });

    await app.handle('/users/7', { method: 'OPTIONS' });
    await app.handle('/users/7', { method: 'HEAD' });
    await app.handle('/users/7');
    await flush();

    expect(exporter.spans.filter((s) => s.kind === SpanKind.SERVER).map((s) => s.name)).toEqual([
      'GET /users/:id',
    ]);
  });

  test('an attribute rule drops one child; its parent and siblings stay', async () => {
    const { app, exporter, flush } = await traced({
      name: 'db.query',
      attributes: { 'db.query.text': /^SELECT 1$/ },
    });

    await app.handle('/users/7');
    await flush();
    const server = exporter.find('GET /users/:id')!;
    const queries = exporter.spans.filter((s) => s.name === 'db.query');

    expect(queries.map((s) => s.attributes['db.query.text'])).toEqual([
      'SELECT * FROM users WHERE id = $1',
    ]);
    expect(queries[0]!.parentSpanId).toBe(server.spanId);
  });

  test('a predicate sees name, kind, attributes and parent; rules are OR-ed', async () => {
    const seen: Array<{ name: string; parent: boolean }> = [];
    const { app, exporter, flush } = await traced([
      (span) => {
        seen.push({ name: span.name, parent: span.parent !== undefined });

        return span.kind === SpanKind.SERVER && span.attributes['http.route'] === '/users/:id';
      },
      { name: 'health.db' },
    ]);

    await app.handle('/users/7');
    await app.handle('/health');
    await flush();

    expect(names(exporter)).toEqual(['GET /health']);
    expect(seen).toContainEqual({ name: 'GET /users/:id', parent: false });
    expect(seen).toContainEqual({ name: 'health.db', parent: true });
    // Under a skipped span, rules aren't asked.
    expect(seen.some((s) => s.name === 'db.query' || s.name === 'health.db.ping')).toBe(false);
  });

  test('a throwing predicate skips nothing; a regexp with the g flag matches every time', async () => {
    const { app, exporter, flush } = await traced([
      () => {
        throw new Error('bad rule');
      },
      { name: /^db\.query$/g },
    ]);

    await app.handle('/users/7');
    await app.handle('/users/8');
    await flush();

    expect(names(exporter)).toEqual(['GET /users/:id', 'GET /users/:id']);
  });

  test('only true skips: an async predicate skips nothing and warns once', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { app, exporter, flush } = await traced([
        (async () => true) as unknown as () => boolean,
        () => 1 as unknown as boolean,
      ]);

      await app.handle('/users/7');
      await app.handle('/users/8');
      await flush();

      expect(exporter.spans.filter((s) => s.kind === SpanKind.SERVER)).toHaveLength(2);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('Promise'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('rules run on sampled spans only', async () => {
    let asked = 0;
    const never: Sampler = { shouldSample: () => false, toString: () => 'never' };
    const { app, telemetry, flush } = await traced(() => {
      asked++;

      return true;
    }, never);

    await app.handle('/users/7');
    await flush();

    expect(asked).toBe(0);
    expect(telemetry.stats.skipped).toBe(0);
  });

  test('an attribute matcher never matches what Object.prototype carries', async () => {
    const { app, exporter, flush } = await traced({ attributes: { constructor: /./ } });

    await app.handle('/users/7');
    await flush();

    expect(exporter.spans).toHaveLength(3);
  });

  test('a predicate returning a truthy non-boolean skips nothing and warns once', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { app, exporter, flush } = await traced(() => 'yes' as unknown as boolean);

      await app.handle('/users/7');
      await app.handle('/users/8');
      await flush();

      expect(exporter.spans.filter((s) => s.kind === SpanKind.SERVER)).toHaveLength(2);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('only true skips'))).toHaveLength(
        1,
      );
    } finally {
      warn.mockRestore();
    }
  });

  test('a throwing predicate warns once', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { app, flush } = await traced(() => {
        throw new Error('bad rule');
      });

      await app.handle('/users/7');
      await app.handle('/users/8');
      await flush();

      expect(warn.mock.calls.filter((c) => String(c[0]).includes('threw'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('a BigInt or circular return warns that only true skips, not that the predicate threw', async () => {
    for (const value of [
      10n,
      (() => {
        const o: Record<string, unknown> = {};

        o.self = o;

        return o;
      })(),
    ]) {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});

      try {
        const { app, exporter, flush } = await traced(() => value as unknown as boolean);

        await app.handle('/users/7');
        await flush();

        const messages = warn.mock.calls.map((c) => String(c[0]));

        expect(exporter.spans.filter((s) => s.kind === SpanKind.SERVER)).toHaveLength(1);
        expect(messages.filter((m) => m.includes('only true skips'))).toHaveLength(1);
        expect(messages.filter((m) => m.includes('threw'))).toHaveLength(0);
      } finally {
        warn.mockRestore();
      }
    }
  });

  test('a method rule without kind skips incoming calls only, not a client span', async () => {
    const { app, exporter, flush } = await traced({ method: 'GET' });

    await app.handle('/users/7');
    trace
      .startSpan('GET', { kind: SpanKind.CLIENT, attributes: { 'http.request.method': 'GET' } })
      ?.end();
    await flush();

    expect(exporter.spans.map((s) => s.kind)).toEqual([SpanKind.CLIENT]);
  });

  test('with the OpenTelemetry SDK, rules run even under an unsampled parent', async () => {
    const started: string[] = [];
    let n = 0;
    const api = {
      ROOT_CONTEXT: { root: true },
      trace: {
        getTracerProvider: () => ({}),
        setSpanContext: (_ctx: unknown, sc: object) => ({ parent: sc }),
        getTracer: () => ({
          // An always-on SDK sampler: it records whatever the parent's flag.
          startSpan(name: string) {
            started.push(name);
            const spanId = (++n).toString(16).padStart(16, '0');

            return {
              spanContext: () => ({ traceId: TRACE, spanId, traceFlags: 1 }),
              isRecording: () => true,
              setAttributes() {},
              addEvent() {},
              setStatus() {},
              updateName() {},
              end() {},
            };
          },
        }),
      },
    };

    @Module({
      imports: [
        TelemetryModule.forRoot({
          tracing: { openTelemetryApi: api, skip: { route: '/health' } },
          metrics: false,
        }),
      ],
      controllers: [Routes],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();
    await app.handle('/health', { headers: { traceparent: `00-${TRACE}-00f067aa0ba902b7-00` } });

    expect(started).toEqual([]);
  });

  test('trace.startSpan() and startActiveSpan() spans are skipped too', async () => {
    const { exporter, flush } = await traced({ name: /^noisy/ });

    trace.startSpan('noisy.manual')?.end();
    trace.startActiveSpan('noisy.active', () => {
      trace.startActiveSpan('under.noisy', () => {});
    });
    trace.startActiveSpan('kept', () => {});
    await flush();

    expect(names(exporter)).toEqual(['kept']);
  });

  test('a matcher with no constraint, an unknown field or a wrong type fails at forRoot()', () => {
    const bad: Array<[unknown, RegExp]> = [
      [{}, /tracing\.skip\[0\] needs one or more/],
      [{ route: process.env.BUNAVEL_TEST_UNSET_ROUTE }, /tracing\.skip\[0\]\.route is undefined/],
      // Dropping the undefined field would widen the rule to every GET.
      [
        { route: process.env.BUNAVEL_TEST_UNSET_ROUTE, method: 'GET' },
        /tracing\.skip\[0\]\.route is undefined/,
      ],
      [{ attributes: {} }, /skip\[0\]\.attributes must be a non-empty object/],
      [{ attributes: { a: { b: 1 } } }, /skip\[0\]\.attributes\['a'\]/],
      [{ method: /GET/ }, /skip\[0\]\.method must be/],
      [{ method: [] }, /skip\[0\]\.method must be/],
      [{ kind: 'server' }, /skip\[0\]\.kind must be/],
      [{ kind: 7 }, /skip\[0\]\.kind must be SpanKind from bunavel\/telemetry \(1 to 5\)/],
      [{ kind: [2, 0] }, /@opentelemetry\/api's SpanKind counts from 0/],
      [{ name: 3 }, /skip\[0\]\.name must be/],
      [{ route: 7 }, /skip\[0\]\.route must be/],
      [null, /skip\[0\] must be a matcher object or a function/],
    ];

    for (const [rule, error] of bad)
      expect(() => TelemetryModule.forRoot({ tracing: { skip: rule as never } })).toThrow(error);

    expect(() =>
      TelemetryModule.forRoot({ tracing: { skip: [{ name: 'a' }, { path: '/x' } as never] } }),
    ).toThrow(/tracing\.skip\[1\]\.path is not a matcher field/);
  });
});
