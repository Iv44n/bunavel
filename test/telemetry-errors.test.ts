// Error tracking on spans: OpenTelemetry's exception.* attributes, the cause chain in
// exception.stacktrace (Error.cause, AggregateError.errors), its bounds, cycles and
// redaction, and the tracing.errors options.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import {
  InMemorySpanExporter,
  Telemetry,
  TelemetryModule,
  trace,
  type ErrorTrackingOptions,
  type SpanAttributes,
} from 'bunavel/telemetry';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

/** The exception event's attributes after `error` is thrown inside a span. */
async function recorded(error: unknown, errors?: ErrorTrackingOptions): Promise<SpanAttributes> {
  const exporter = new InMemorySpanExporter();

  @Module({
    imports: [TelemetryModule.forRoot({ tracing: { exporter, errors }, metrics: false })],
  })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  await app.init();

  expect(() =>
    trace.startActiveSpan('work', () => {
      throw error;
    }),
  ).toThrow();
  await app.get(Telemetry).forceFlush();
  const event = exporter.find('work')!.events.find((e) => e.name === 'exception')!;

  return event.attributes!;
}

const stacktrace = (a: SpanAttributes): string => a['exception.stacktrace'] as string;

describe('exception attributes', () => {
  test('an error alone: type, message and its own stack, unchanged', async () => {
    const error = new TypeError('bad input');
    const a = await recorded(error);

    expect(a['exception.type']).toBe('TypeError');
    expect(a['exception.message']).toBe('bad input');
    expect(stacktrace(a)).toBe(error.stack!);
  });

  test('Error.cause: each cause appended as Caused by:, outermost first', async () => {
    const root = new RangeError('socket closed');
    const mid = new Error('query failed', { cause: root });
    const a = await recorded(new Error('loading user 7 failed', { cause: mid }));
    const text = stacktrace(a);

    expect(a['exception.message']).toBe('loading user 7 failed');
    expect(text).toContain('\nCaused by: Error: query failed\n');
    expect(text).toContain('\nCaused by: RangeError: socket closed\n');
    expect(text.indexOf('query failed')).toBeLessThan(text.indexOf('socket closed'));
  });

  test('a cause that is not an Error is named by its type', async () => {
    const a = await recorded(new Error('outer', { cause: 'disk full' }));

    expect(stacktrace(a)).toContain('\nCaused by: string: disk full');
  });

  test('an error-shaped object (another realm) is described like an Error', async () => {
    const foreign = {
      name: 'ForeignError',
      message: 'from a worker',
      stack: 'ForeignError: from a worker\n    at w (/w.js:1:1)',
    };
    const a = await recorded(new Error('outer', { cause: foreign }));

    expect(stacktrace(a)).toContain('Caused by: ForeignError: from a worker\n    at w (/w.js:1:1)');
  });

  test('AggregateError: its errors listed one level deeper, with their own causes', async () => {
    const a = await recorded(
      new AggregateError(
        [new Error('first'), new Error('second', { cause: new Error('second root') })],
        'all failed',
      ),
    );
    const text = stacktrace(a);

    expect(a['exception.type']).toBe('AggregateError');
    expect(text).toContain('\n  Aggregated error 1 of 2: Error: first\n');
    expect(text).toContain('\n  Aggregated error 2 of 2: Error: second\n');
    expect(text).toContain('\n  Caused by: Error: second root\n');
  });

  test('aggregate errors past maxAggregateErrors are counted, not listed', async () => {
    const errors = Array.from({ length: 5 }, (_, i) => new Error(`e${i}`));
    const a = await recorded(new AggregateError(errors, 'many'), { maxAggregateErrors: 2 });
    const text = stacktrace(a);

    expect(text).toContain('Aggregated error 2 of 5');
    expect(text).not.toContain('Aggregated error 3 of 5');
    expect(text).toContain('3 more aggregated errors not shown');
  });

  test('a chain past its size bound says it was cut', async () => {
    const errors = Array.from({ length: 80 }, (_, i) => {
      const e = new Error(`e${i}`);

      e.stack = `Error: e${i}\n${'    at f (/x.ts:1:1)\n'.repeat(40)}`;

      return e;
    });
    const text = stacktrace(
      await recorded(new AggregateError(errors, 'big'), { maxAggregateErrors: 100 }),
    );

    expect(text).toContain('the rest of the chain not shown');
    expect(text).not.toContain('Aggregated error 80 of 80');
  });

  test('a cycle is named once, not followed', async () => {
    const a1 = new Error('a');
    const b = new Error('b', { cause: a1 });

    (a1 as { cause?: unknown }).cause = b;
    const text = stacktrace(await recorded(a1));

    expect(text).toContain('Caused by: Error: b');
    expect(text).toContain('Caused by: [circular] Error: a');
    expect(text.split('Caused by:').length).toBe(3);
  });

  test('an error that is its own cause, and an aggregate holding itself', async () => {
    const self = new Error('self');

    (self as { cause?: unknown }).cause = self;
    expect(stacktrace(await recorded(self))).toContain('Caused by: [circular] Error: self');

    const agg = new AggregateError([], 'agg');

    agg.errors.push(agg);
    expect(stacktrace(await recorded(agg))).toContain('[circular] AggregateError: agg');
  });

  test('depth: causes past maxCauseDepth are cut with a marker; 0 records the error alone', async () => {
    let error = new Error('level 0');

    for (let i = 1; i <= 20; i++) error = new Error(`level ${i}`, { cause: error });

    const text = stacktrace(await recorded(error, { maxCauseDepth: 3 }));

    expect(text.split('Caused by:').length).toBe(5); // 3 causes and the marker
    expect(text).toContain('level 17');
    expect(text).not.toContain('level 16\n');
    expect(text).toContain('(deeper causes not shown)');

    const alone = await recorded(error, { maxCauseDepth: 0 });

    expect(stacktrace(alone)).not.toContain('Caused by:');
  });

  test('the default depth is bounded, and so is the text of a huge chain', async () => {
    let error = new Error('x'.repeat(5000));

    for (let i = 0; i < 100; i++) error = new Error(`${i} ${'y'.repeat(5000)}`, { cause: error });

    const a = await recorded(error);

    expect(stacktrace(a).split('Caused by:').length).toBeLessThanOrEqual(10);
    expect(stacktrace(a).length).toBeLessThanOrEqual(32_768);
    expect((a['exception.message'] as string).length).toBeLessThanOrEqual(8192);
  });

  test('credentials are redacted in the message and every cause', async () => {
    const cause = new Error('auth with Bearer abcDEF123secretTOKEN failed');
    const a = await recorded(
      new Error('connect postgres://admin:hunter2secret@db:5432/app', { cause }),
    );
    const text = JSON.stringify(a);

    expect(text).not.toContain('hunter2secret');
    expect(text).not.toContain('abcDEF123secretTOKEN');
    expect(text).toContain('db:5432');
  });

  test('getters that throw and a thrown non-error never break recording', async () => {
    const hostile = new Error('hostile');

    Object.defineProperty(hostile, 'cause', {
      get() {
        throw new Error('no');
      },
    });
    Object.defineProperty(hostile, 'stack', {
      get() {
        throw new Error('no');
      },
    });
    const a = await recorded(hostile);

    expect(a['exception.message']).toBe('hostile');

    const n = await recorded(42);

    expect(n['exception.type']).toBe('number');
    expect(n['exception.message']).toBe('42');
  });

  test('the same error in two branches is described twice, not called circular', async () => {
    const shared = new Error('shared');
    const text = stacktrace(await recorded(new AggregateError([shared, shared], 'twice')));

    expect(text).not.toContain('[circular]');
    expect(text.split('Error: shared').length).toBe(3);
  });

  test('a credential straddling a stack cut is still redacted', async () => {
    const error = new Error('long');

    // The token starts just before the 8 KiB cut of one stack.
    error.stack = `Error: long\n${'x'.repeat(8180)} token=abcdefSECRET123456789`;

    expect(stacktrace(await recorded(error))).not.toContain('abcdefSECRET');

    const cause = new Error('inner');

    cause.stack = `Error: inner\n${'y'.repeat(8180)} Bearer abcdefSECRET123456789`;
    expect(stacktrace(await recorded(new Error('outer', { cause })))).not.toContain('abcdefSECRET');
  });

  test('a revoked Proxy as the error or its cause', async () => {
    const { proxy, revoke } = Proxy.revocable(new Error('p'), {});

    revoke();
    expect((await recorded(new Error('outer', { cause: proxy })))['exception.message']).toBe(
      'outer',
    );
    expect((await recorded(proxy))['exception.type']).toBe('Object');
  });

  test("a cause whose stack lacks its message (a ZodError's) keeps it", async () => {
    const { z } = await import('zod');
    const parsed = z.object({ age: z.number() }).safeParse({ age: 'x' });
    const zodError = parsed.error!;
    const text = stacktrace(await recorded(new Error('invalid body', { cause: zodError })));

    expect(text).toContain(`Caused by: ${zodError.name}: `);
    expect(text).toContain('age');
  });

  test('error.type and the status follow exception.type for a thrown plain object', async () => {
    const exporter = new InMemorySpanExporter();

    @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter }, metrics: false })] })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();
    expect(() =>
      trace.startActiveSpan('work', () => {
        throw { name: 'Shaped', message: 'not an Error' };
      }),
    ).toThrow();
    await app.get(Telemetry).forceFlush();
    const span = exporter.find('work')!;

    // A plain object's name is data: not trusted as a type (bounded cardinality).
    expect(span.attributes['error.type']).toBe('Object');
    expect(span.status.message).toBe('not an Error');
    expect(span.events[0]!.attributes!['exception.type']).toBe('Object');
  });

  test('`throw { code: 1 }`: Object on the span and as the metric label alike', async () => {
    const { errorType } = await import('../packages/telemetry/src/errors/exception-attributes');
    const exporter = new InMemorySpanExporter();

    @Module({ imports: [TelemetryModule.forRoot({ tracing: { exporter }, metrics: false })] })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    await app.init();
    expect(() =>
      trace.startActiveSpan('work', () => {
        throw { code: 1 };
      }),
    ).toThrow();
    await app.get(Telemetry).forceFlush();
    const span = exporter.find('work')!;

    expect(span.attributes['error.type']).toBe('Object');
    expect(span.events[0]!.attributes!['exception.type']).toBe('Object');
    // The metric observer's label comes from the same function.
    expect(errorType({ code: 1 })).toBe('Object');
    expect(errorType(new TypeError('x'))).toBe('TypeError');
    expect(errorType('text')).toBe('string');
  });

  test('bad tracing.errors options fail at forRoot()', () => {
    expect(() => TelemetryModule.forRoot({ tracing: { errors: { maxCauseDepth: -1 } } })).toThrow(
      /maxCauseDepth/,
    );
    expect(() =>
      TelemetryModule.forRoot({ tracing: { errors: { sourceContext: { lines: 1.5 } } } }),
    ).toThrow(/sourceContext\.lines/);
  });
});
