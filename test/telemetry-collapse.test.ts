// tracing.collapse (opt-in): runs of identical sibling spans (an N+1 loop) keep their first few
// and fold the rest into one summary span, never folding a failed span, one with events, one
// with children (even a child started after it ended) or one whose context was propagated.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import {
  formatTraceparent,
  InMemorySpanExporter,
  Span as Traced,
  SpanStatusCode,
  Telemetry,
  TelemetryModule,
  trace,
  type SpanCollapseOptions,
  type SpanData,
} from 'bunavel/telemetry';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function traced(collapse: SpanCollapseOptions | boolean | 'unset' = true) {
  const exporter = new InMemorySpanExporter();
  const tracing = collapse === 'unset' ? { exporter } : { exporter, collapse };

  @Module({ imports: [TelemetryModule.forRoot({ tracing, metrics: false })] })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();
  const telemetry = app.get(Telemetry);

  return { exporter, telemetry, flush: () => telemetry.forceFlush() };
}

const USERS = 'SELECT * FROM users WHERE id = $1';
const ORDERS = 'SELECT * FROM orders WHERE user_id = $1';
const FN = { 'code.function.name': 'Users.load' };

function query(text: string, fail = false): void {
  try {
    trace.startActiveSpan(
      'db.query',
      () => {
        if (fail) throw new Error('deadlock');
      },
      { attributes: { 'db.system.name': 'postgresql', 'db.query.text': text } },
    );
  } catch {}
}

const named = (spans: SpanData[], name: string) => spans.filter((s) => s.name === name);
const summaries = (spans: SpanData[]) =>
  spans.filter((s) => s.attributes['bunavel.collapsed.count'] !== undefined);
const counts = (spans: SpanData[]) =>
  summaries(spans).map((s) => s.attributes['bunavel.collapsed.count']);

/** Waits until `ready()` holds (polling), so a slow runner can't flake timing tests. */
async function until(ready: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = performance.now() + timeoutMs;

  while (!ready() && performance.now() < end) await Bun.sleep(5);
}

/** Every exported span's parent was exported too (no orphans), roots aside. */
function linked(spans: SpanData[]): boolean {
  const ids = new Set(spans.map((s) => s.spanId));

  return spans.every((s) => s.parentSpanId === undefined || ids.has(s.parentSpanId));
}

describe('collapsing identical siblings', () => {
  test('an N+1 loop keeps the first 5 and folds the rest into one summary', async () => {
    const { exporter, telemetry, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 20; i++) query(USERS);
    });
    await flush();
    const root = exporter.find('handler')!;
    const queries = named(exporter.spans, 'db.query');
    const [summary, ...more] = summaries(exporter.spans);

    expect(more).toHaveLength(0);
    expect(queries).toHaveLength(6); // 5 kept and the summary
    expect(queries.every((s) => s.parentSpanId === root.spanId)).toBe(true);
    expect(summary!.attributes).toMatchObject({
      'db.query.text': USERS,
      'db.system.name': 'postgresql',
      'bunavel.collapsed.count': 15,
      'bunavel.collapsed.run.count': 20,
      'bunavel.collapsed.run.errors': 0,
    });
    const a = summary!.attributes;

    expect(a['bunavel.collapsed.run.duration.min_ns']).toBeLessThanOrEqual(
      a['bunavel.collapsed.run.duration.max_ns'] as number,
    );
    expect(a['bunavel.collapsed.run.duration.total_ns']).toBeGreaterThanOrEqual(
      a['bunavel.collapsed.run.duration.max_ns'] as number,
    );
    expect(summary!.status.code).toBe(SpanStatusCode.UNSET);
    expect(summary!.traceId).toBe(root.traceId);
    expect(summary!.startNs).toBeLessThanOrEqual(summary!.endNs);
    expect(telemetry.stats).toMatchObject({ collapsed: 15, exported: 7, skipped: 0 });
  });

  test('interleaved loops collapse per query; different queries never merge', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 10; i++) {
        query(USERS);
        query(ORDERS);
      }

      query('SELECT 1');
    });
    await flush();
    const byText = (t: string) =>
      named(exporter.spans, 'db.query').filter((s) => s.attributes['db.query.text'] === t);

    expect(byText(USERS)).toHaveLength(6);
    expect(byText(ORDERS)).toHaveLength(6);
    expect(byText('SELECT 1')).toHaveLength(1);
    expect(counts(exporter.spans)).toEqual([5, 5]);
  });

  test('siblings under different parents are separate runs', async () => {
    const { exporter, flush } = await traced();

    for (let r = 0; r < 3; r++)
      trace.startActiveSpan('handler', () => {
        for (let i = 0; i < 4; i++) query(USERS);
      });

    await flush();

    expect(named(exporter.spans, 'db.query')).toHaveLength(12);
    expect(summaries(exporter.spans)).toHaveLength(0);
  });

  test('one span past keep is exported itself, not as a summary of one', async () => {
    const { exporter, telemetry, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 6; i++) query(USERS);
    });
    await flush();

    expect(named(exporter.spans, 'db.query')).toHaveLength(6);
    expect(summaries(exporter.spans)).toHaveLength(0);
    expect(telemetry.stats.collapsed).toBe(0);
  });

  test('failed spans inside a run are always exported, and counted', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 20; i++) query(USERS, i === 7 || i === 15);
    });
    await flush();
    const queries = named(exporter.spans, 'db.query');
    const failed = queries.filter((s) => s.status.code === SpanStatusCode.ERROR);
    const [summary] = summaries(exporter.spans);

    expect(failed).toHaveLength(2);
    expect(failed.every((s) => s.events[0]?.name === 'exception')).toBe(true);
    expect(queries).toHaveLength(5 + 2 + 1);
    expect(summary!.attributes).toMatchObject({
      'bunavel.collapsed.count': 13,
      'bunavel.collapsed.run.count': 20,
      'bunavel.collapsed.run.errors': 2,
    });
  });

  test('spans with events, or with no key attribute, are never folded', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 10; i++) trace.startActiveSpan('compute', () => {});

      for (let i = 0; i < 10; i++)
        trace.startActiveSpan('db.query', (span) => void span?.addEvent('retry', { n: i }), {
          attributes: { 'db.query.text': USERS },
        });
    });
    await flush();

    expect(named(exporter.spans, 'compute')).toHaveLength(10);
    expect(named(exporter.spans, 'db.query')).toHaveLength(10);
    expect(summaries(exporter.spans)).toHaveLength(0);
  });

  test('a span with children is never folded: nothing is orphaned', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 10; i++)
        trace.startActiveSpan('Users.load', () => query(USERS), { attributes: FN });

      // Leaves, siblings of the parents above, still collapse.
      for (let i = 0; i < 10; i++)
        trace.startActiveSpan('Users.load', () => {}, { attributes: FN });
    });
    await flush();

    // 10 parents kept whole, 5 leaves kept and a summary of the other 5.
    expect(named(exporter.spans, 'Users.load')).toHaveLength(16);
    expect(named(exporter.spans, 'db.query')).toHaveLength(10);
    expect(counts(exporter.spans)).toEqual([5]);
    expect(linked(exporter.spans)).toBe(true);
  });

  test('a child started after its parent ended (setImmediate) keeps the parent whole', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 10; i++)
        trace.startActiveSpan(
          'Users.load',
          () => void setImmediate(() => trace.startActiveSpan('later', () => {})),
          { attributes: FN },
        );
    });
    await Bun.sleep(10);
    await flush();

    expect(named(exporter.spans, 'later')).toHaveLength(10);
    expect(named(exporter.spans, 'Users.load')).toHaveLength(10);
    expect(summaries(exporter.spans)).toHaveLength(0);
    expect(linked(exporter.spans)).toBe(true);
  });

  test('a span whose context was propagated (trace.fetch in a loop) is never folded', async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response('ok') });

    opened.push({ close: async () => void server.stop(true) });
    const { exporter, flush } = await traced();

    await trace.startActiveSpan('handler', async () => {
      for (let i = 0; i < 8; i++) await trace.fetch(`http://127.0.0.1:${server.port}/users`);

      // The same calls without trace context headers: folded.
      for (let i = 0; i < 8; i++)
        trace.startActiveSpan('GET', () => {}, {
          attributes: { 'url.full': 'http://example.test/users', 'http.request.method': 'GET' },
        });
    });
    await flush();
    const fetches = named(exporter.spans, 'GET');

    expect(fetches.filter((s) => s.attributes['server.address'] === '127.0.0.1')).toHaveLength(8);
    expect(counts(exporter.spans)).toEqual([3]);
  });

  test('every key attribute present is part of the key: INSERT and DELETE never merge', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 24; i++)
        trace.startActiveSpan('db.query', () => {}, {
          attributes: {
            'db.query.summary': 'users',
            'db.operation.name': i % 2 ? 'DELETE' : 'INSERT',
          },
        });
    });
    await flush();
    const byOp = summaries(exporter.spans).map((s) => [
      s.attributes['db.operation.name'],
      s.attributes['bunavel.collapsed.count'],
    ]);

    expect(byOp).toEqual([
      ['INSERT', 7],
      ['DELETE', 7],
    ]);
  });

  test('children a handler did not await (setTimeout) are summarised after the hold', async () => {
    const exporter = new InMemorySpanExporter();

    @Module({
      imports: [
        TelemetryModule.forRoot({
          tracing: { exporter, collapse: true, batch: { scheduledDelayMillis: 50 } },
          metrics: false,
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();

    trace.startActiveSpan('handler', () => {
      setTimeout(() => {
        for (let i = 0; i < 20; i++) query(USERS);
      }, 5);
    });
    // The hold is 0.5 to 1 s, and nothing flushes here: well before the 30 s idle close.
    await until(() => counts(exporter.spans).length > 0, 5000);

    expect(counts(exporter.spans)).toEqual([15]);
  });

  test('a flush with the processor closed neither spins nor loses count', async () => {
    const { telemetry } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 12; i++) query(USERS);
    });
    await telemetry.processor!.shutdown();
    // A spin would hold the event loop (and this timer) for the whole 3 s.
    const timer = setInterval(() => {}, 1);
    const started = performance.now();

    await telemetry.forceFlush(3000);
    clearInterval(timer);

    expect(performance.now() - started).toBeLessThan(1500);
    // The summary had nowhere to go: counted as dropped.
    expect(telemetry.stats.dropped).toBe(1);
  });

  test('spans with only system attributes (query capture off) are never folded', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 12; i++)
        trace.startActiveSpan('db.query', () => {}, {
          attributes: { 'db.system.name': 'postgresql', 'server.address': 'db' },
        });

      // An operation on a collection identifies the query (both are needed).
      for (let i = 0; i < 12; i++)
        trace.startActiveSpan('db.select', () => {}, {
          attributes: { 'db.operation.name': 'SELECT', 'db.collection.name': 'users' },
        });

      for (let i = 0; i < 12; i++)
        trace.startActiveSpan('db.op', () => {}, { attributes: { 'db.operation.name': 'SELECT' } });
    });
    await flush();

    expect(named(exporter.spans, 'db.query')).toHaveLength(12);
    expect(named(exporter.spans, 'db.op')).toHaveLength(12);
    expect(named(exporter.spans, 'db.select')).toHaveLength(6);
    expect(summaries(exporter.spans)[0]!.attributes).toMatchObject({
      'db.operation.name': 'SELECT',
      'db.collection.name': 'users',
      'bunavel.collapsed.count': 7,
    });
  });

  test('a span another span links to is never folded (enqueue, then a batch flush)', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      const enqueued: Array<{ traceId: string; spanId: string }> = [];

      for (let i = 0; i < 10; i++)
        trace.startActiveSpan('enqueue', (span) => void enqueued.push(span!.spanContext()), {
          attributes: { 'messaging.destination.name': 'emails' },
        });

      trace.startActiveSpan('flush batch', (span) => {
        for (const ctx of enqueued) span?.addLink({ traceId: ctx.traceId, spanId: ctx.spanId });
      });
    });
    await flush();
    const ids = new Set(exporter.spans.map((s) => s.spanId));
    const links = exporter.find('flush batch')!.links;

    expect(named(exporter.spans, 'enqueue')).toHaveLength(10);
    expect(links.every((l) => ids.has(l.spanId))).toBe(true);
  });

  test('a propagated span stays whole however many other contexts are propagated', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 9; i++)
        trace.startActiveSpan('publish', (span) => void formatTraceparent(span!.spanContext()), {
          attributes: { 'messaging.destination.name': 'orders' },
        });

      // Enough other propagations to push the ids above out of the capped id set.
      for (let i = 0; i < 17_000; i++)
        formatTraceparent({
          traceId: 'b'.repeat(32),
          spanId: i.toString(16).padStart(16, '0'),
          traceFlags: 1,
        });
    });
    await flush();

    expect(named(exporter.spans, 'publish')).toHaveLength(9);
  });

  test("a child started by another app's tracer keeps this app's span whole", async () => {
    const a = await traced();
    const b = await traced(false);
    const tracerA = a.telemetry.tracer!;
    const root = tracerA.startSpan('handler', 1, undefined);

    for (let i = 0; i < 9; i++) {
      const load = tracerA.startSpan('Users.load', 1, root.spanContext(), undefined, FN);

      b.telemetry.tracer!.startSpan('child', 1, load.spanContext()).end();
      load.end();
    }

    root.end();
    await a.flush();

    expect(named(a.exporter.spans, 'Users.load')).toHaveLength(9);
    expect(summaries(a.exporter.spans)).toHaveLength(0);
  });

  test('a context rebuilt as a new object and formatted is never folded either', async () => {
    class Publisher {
      @Traced()
      publish(): string {
        const c = trace.activeContext()!;

        return formatTraceparent({
          traceId: c.traceId,
          spanId: c.spanId,
          traceFlags: c.traceFlags,
        });
      }
    }
    const { exporter, flush } = await traced();
    const publisher = new Publisher();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 12; i++) publisher.publish();
    });
    await flush();

    expect(named(exporter.spans, 'Publisher.publish')).toHaveLength(12);
  });

  /** More id-only references than the fallback id set holds, even past its hard cap. */
  function flood(): void {
    for (let i = 0; i < 140_000; i++)
      formatTraceparent({
        traceId: 'c'.repeat(32),
        spanId: (0x1000000 + i).toString(16).padStart(16, '0'),
        traceFlags: 1,
      });
  }

  /** Nine identical open spans under an active `handler`; `refer` gets them, then they end. */
  async function referThenEnd(
    refer: (contexts: Array<{ traceId: string; spanId: string }>) => void,
  ) {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      const loads = Array.from({ length: 9 }, () =>
        trace.startSpan('Users.load', { attributes: FN }),
      );

      refer(loads.map((s) => s!.spanContext()));
      flood();

      for (const s of loads) s!.end();
    });
    await flush();

    return exporter;
  }

  test('a rebuilt context of a still-open span keeps it whole after any burst of others', async () => {
    const exporter = await referThenEnd((contexts) => {
      for (const c of contexts)
        formatTraceparent({ traceId: c.traceId, spanId: c.spanId, traceFlags: 1 });
    });

    expect(named(exporter.spans, 'Users.load')).toHaveLength(9);
    expect(summaries(exporter.spans)).toHaveLength(0);
  });

  test('a link to a still-open span keeps it whole after any burst of others', async () => {
    const exporter = await referThenEnd((contexts) => {
      trace.startActiveSpan('consumer', (span) => {
        for (const c of contexts) span!.addLink({ traceId: c.traceId, spanId: c.spanId });
      });
    });
    const ids = new Set(exporter.spans.map((s) => s.spanId));

    expect(named(exporter.spans, 'Users.load')).toHaveLength(9);
    expect(exporter.find('consumer')!.links.every((l) => ids.has(l.spanId))).toBe(true);
  });

  test('a link to a held candidate (ended, waiting out its grace) keeps it whole', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      const loads = Array.from({ length: 9 }, () =>
        trace.startSpan('Users.load', { attributes: FN }),
      );

      for (const s of loads) s!.end();

      trace.startActiveSpan('consumer', (span) => {
        for (const s of loads) span!.addLink(s!.spanContext());
      });
      flood();
    });
    await flush();

    expect(named(exporter.spans, 'Users.load')).toHaveLength(9);
    expect(summaries(exporter.spans)).toHaveLength(0);
  });

  test('with the OpenTelemetry SDK, a collapse setting warns once at boot', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const api = {
      ROOT_CONTEXT: {},
      trace: {
        getTracerProvider: () => ({}),
        setSpanContext: (_c: unknown, sc: object) => ({ parent: sc }),
        getTracer: () => ({}),
      },
    };

    try {
      @Module({
        imports: [
          TelemetryModule.forRoot({
            tracing: { collapse: true, openTelemetryApi: api },
            metrics: false,
          }),
        ],
      })
      class M {}
      const app = await Bunavel.create(M);

      opened.push(app);
      await app.init();

      expect(
        warn.mock.calls.filter((c) => String(c[0]).includes('collapsing is off')),
      ).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test('a context written by formatTraceparent() (manual propagation) is never folded', async () => {
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 10; i++)
        trace.startActiveSpan('publish', (span) => void formatTraceparent(span!.spanContext()), {
          attributes: { 'messaging.destination.name': 'orders' },
        });
    });
    await flush();

    expect(named(exporter.spans, 'publish')).toHaveLength(10);
    expect(summaries(exporter.spans)).toHaveLength(0);
  });

  test('@Span() methods carry code.function.name, so their loops collapse', async () => {
    class Users {
      @Traced()
      load(): number {
        return 1;
      }
    }
    const { exporter, flush } = await traced();
    const users = new Users();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 12; i++) users.load();
    });
    await flush();

    expect(named(exporter.spans, 'Users.load')[0]!.attributes['code.function.name']).toBe(
      'Users.load',
    );
    expect(counts(exporter.spans)).toEqual([7]);
  });

  test('spans ending while shutdown flushes are exported whole, never lost', async () => {
    const spans: SpanData[] = [];
    const slow = {
      async export(batch: readonly SpanData[]) {
        await Bun.sleep(30);
        spans.push(...batch);

        return { ok: true as const };
      },
    };

    @Module({
      imports: [
        TelemetryModule.forRoot({ tracing: { exporter: slow, collapse: true }, metrics: false }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    await app.init();
    const telemetry = app.get(Telemetry);

    trace.startActiveSpan('before', () => {});
    const closing = telemetry.shutdown();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 22; i++) query(USERS);
    });
    await closing;
    await app.close();

    expect(named(spans, 'db.query')).toHaveLength(22);
    expect(telemetry.stats).toMatchObject({ collapsed: 0, dropped: 0, failed: 0, exported: 24 });
  });

  test('static @Span() methods are named after their own class', async () => {
    class Orders {
      @Traced()
      static load(): number {
        return 1;
      }
    }
    class Invoices {
      @Traced()
      static load(): number {
        return 2;
      }
    }
    const { exporter, flush } = await traced();

    trace.startActiveSpan('handler', () => {
      for (let i = 0; i < 12; i++) {
        Orders.load();
        Invoices.load();
      }
    });
    await flush();

    for (const name of ['Orders.load', 'Invoices.load']) {
      const spans = named(exporter.spans, name);

      expect(spans).toHaveLength(6);
      expect(spans.every((s) => s.attributes['code.function.name'] === name)).toBe(true);
    }

    expect(counts(exporter.spans)).toEqual([7, 7]);
  });

  test('summaries past the batch queue are not dropped on flush', async () => {
    const exporter = new InMemorySpanExporter();

    @Module({
      imports: [
        TelemetryModule.forRoot({
          tracing: {
            exporter,
            collapse: { keep: 0 },
            batch: { maxQueueSize: 4096, maxExportBatchSize: 512 },
          },
          metrics: false,
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();
    const telemetry = app.get(Telemetry);

    for (let p = 0; p < 4000; p++)
      trace.startActiveSpan('handler', () => {
        for (let i = 0; i < 7; i++) query(USERS);
      });

    await telemetry.forceFlush();

    expect(telemetry.stats.dropped).toBe(0);
    expect(summaries(exporter.spans)).toHaveLength(4000);
    expect(named(exporter.spans, 'handler')).toHaveLength(4000);
  });

  test('a summary goes out on flush while the parent is still open', async () => {
    const { exporter, flush } = await traced();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const done = trace.startActiveSpan('worker', async () => {
      for (let i = 0; i < 12; i++) query(USERS);

      await gate;
    });

    await flush();

    expect(counts(exporter.spans)).toEqual([7]);
    expect(exporter.find('worker')).toBeUndefined();
    release();
    await done;
    await flush();
    expect(exporter.find('worker')).toBeDefined();
  });

  test('keep and keyAttributes are options', async () => {
    const { exporter, flush } = await traced({ keep: 2, keyAttributes: ['tenant'] });

    trace.startActiveSpan('handler', () => {
      // Different query texts, one tenant: the same span by these keys.
      for (let i = 0; i < 6; i++)
        trace.startActiveSpan('db.query', () => {}, {
          attributes: { 'db.query.text': `q${i}`, tenant: 'a' },
        });
    });
    await flush();
    const [summary] = summaries(exporter.spans);

    expect(named(exporter.spans, 'db.query')).toHaveLength(3);
    expect(summary!.attributes).toEqual(
      expect.objectContaining({ tenant: 'a', 'bunavel.collapsed.count': 4 }),
    );
    expect(summary!.attributes['db.query.text']).toBeUndefined();
  });

  test('off by default, and with collapse: false or enabled: false', async () => {
    for (const off of ['unset', false, { enabled: false }] as const) {
      const { exporter, telemetry, flush } = await traced(off);

      trace.startActiveSpan('handler', () => {
        for (let i = 0; i < 20; i++) query(USERS);
      });
      await flush();

      expect(named(exporter.spans, 'db.query')).toHaveLength(20);
      expect(summaries(exporter.spans)).toHaveLength(0);
      expect(telemetry.stats.collapsed).toBe(0);
    }
  });

  test('bad options fail at forRoot()', () => {
    for (const collapse of [{ keep: -1 }, { keep: 1.5 }])
      expect(() => TelemetryModule.forRoot({ tracing: { collapse } })).toThrow(/collapse\.keep/);

    expect(() => TelemetryModule.forRoot({ tracing: { collapse: null as never } })).toThrow(
      /tracing\.collapse must be/,
    );
    expect(() =>
      TelemetryModule.forRoot({ tracing: { collapse: { enabled: 'yes' as never } } }),
    ).toThrow(/collapse\.enabled/);
    expect(() => TelemetryModule.forRoot({ tracing: { collapse: { kepe: 3 } as never } })).toThrow(
      /tracing\.collapse\.kepe is not an option/,
    );

    for (const [option, value] of [
      ['maxHeld', 0],
      ['maxRuns', 1.5],
    ] as const)
      expect(() => TelemetryModule.forRoot({ tracing: { collapse: { [option]: value } } })).toThrow(
        new RegExp(`collapse\\.${option} must be a whole number`),
      );

    for (const keyAttributes of [[], [''], [[]], [3]])
      expect(() =>
        TelemetryModule.forRoot({
          tracing: { collapse: { keyAttributes: keyAttributes as never } },
        }),
      ).toThrow(/keyAttributes must be a non-empty list/);
  });
});
