// TypeORM query spans waiting for their afterQuery: which calls a runner drops, and when.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { SpanStatusCode, trace } from 'bunavel/telemetry';
import { Instrumentation } from '../packages/core/src/internal';
import {
  MAX_PENDING_QUERIES,
  STALE_QUERY_MS,
  traceQueries,
} from '../packages/typeorm/src/utils/query-spans';
import { closeApps, spanApp } from './fixtures/db-spans';

afterEach(closeApps);

interface Subscriber {
  beforeQuery(e: object): void;
  afterQuery(e: object): void;
}

/** A TypeORM subscriber for a Postgres data source, its runner, and a clock to move. */
async function setup() {
  const { clientSpans } = await spanApp([]);
  const instrumentation = Instrumentation.latest;
  const options = { type: 'postgres', host: 'db', database: 'app' } as never;
  const Spans = traceQueries(options, () => instrumentation);
  const subscriber = new Spans() as Subscriber;
  const runner = {};
  const clock = { now: 1_000 };
  const spy = spyOn(performance, 'now').mockImplementation(() => clock.now);
  const event = (query: string) => ({ dataSource: { options }, queryRunner: runner, query });
  const texts = async () => (await clientSpans()).map((s) => s.attributes['db.query.text']);

  return { subscriber, clock, spy, event, texts, clientSpans };
}

describe('TypeORM pending queries', () => {
  test('a long query survives other statements starting past STALE_QUERY_MS', async () => {
    const { subscriber, clock, spy, event, texts } = await setup();

    try {
      await trace.startActiveSpan('outer', () => {
        subscriber.beforeQuery(event('select pg_sleep(900)'));
        clock.now += STALE_QUERY_MS + 60_000;
        subscriber.beforeQuery(event('select 2'));
        subscriber.afterQuery({ ...event('select 2'), success: true });
        subscriber.afterQuery({ ...event('select pg_sleep(900)'), success: true });
      });
    } finally {
      spy.mockRestore();
    }

    expect((await texts()).sort()).toEqual(['select ?', 'select pg_sleep(?)']);
  });

  test('a stale call for the same statement is ended failed when it starts again', async () => {
    const { subscriber, clock, spy, event, clientSpans } = await setup();

    try {
      await trace.startActiveSpan('outer', () => {
        // Its afterQuery never comes (a driver path that skips the event).
        subscriber.beforeQuery(event('select 1'));
        clock.now += STALE_QUERY_MS + 60_000;
        subscriber.beforeQuery(event('select 1'));
        subscriber.afterQuery({ ...event('select 1'), success: true });
        // Nothing left to end: the stale call was dropped, not paired with this.
        subscriber.afterQuery({ ...event('select 1'), success: true });
      });
    } finally {
      spy.mockRestore();
    }

    // The stale call is not left open: it ends failed, its outcome unknown.
    const spans = await clientSpans();

    expect(spans.map((s) => s.status.code)).toEqual([SpanStatusCode.ERROR, SpanStatusCode.UNSET]);
    expect(spans[0]!.attributes['error.type']).toBe('_OTHER');
    expect(spans.map((s) => s.attributes['db.query.text'])).toEqual(['select ?', 'select ?']);
  });

  test('a fresh call for the same statement is kept: concurrent identical queries', async () => {
    const { subscriber, spy, event, texts } = await setup();

    try {
      await trace.startActiveSpan('outer', () => {
        subscriber.beforeQuery(event('select 1'));
        subscriber.beforeQuery(event('select 1'));
        subscriber.afterQuery({ ...event('select 1'), success: true });
        subscriber.afterQuery({ ...event('select 1'), success: true });
      });
    } finally {
      spy.mockRestore();
    }

    expect(await texts()).toEqual(['select ?', 'select ?']);
  });

  test(`a runner holds at most MAX_PENDING_QUERIES calls, ending the oldest`, async () => {
    const { subscriber, spy, event, clientSpans } = await setup();

    try {
      await trace.startActiveSpan('outer', () => {
        for (let i = 0; i <= MAX_PENDING_QUERIES; i++) subscriber.beforeQuery(event(`select ${i}`));

        // The first was dropped, ended failed; the newest still ends.
        subscriber.afterQuery({ ...event('select 0'), success: true });
        subscriber.afterQuery({ ...event(`select ${MAX_PENDING_QUERIES}`), success: true });
      });
    } finally {
      spy.mockRestore();
    }

    const spans = await clientSpans();

    expect(spans.map((s) => s.status.code)).toEqual([SpanStatusCode.ERROR, SpanStatusCode.UNSET]);
    expect(spans[0]!.attributes['error.type']).toBe('_OTHER');
  });

  test('calls left on a released runner end failed when it is used again', async () => {
    const { subscriber, event, spy, clientSpans } = await setup();
    const runner = event('x').queryRunner as { isReleased?: boolean };

    try {
      await trace.startActiveSpan('outer', () => {
        subscriber.beforeQuery(event('select 1'));
        runner.isReleased = true;
        subscriber.beforeQuery(event('select 2'));
      });
    } finally {
      spy.mockRestore();
    }

    const spans = await clientSpans();

    expect(spans).toHaveLength(1);
    expect(spans[0]!.status.code).toBe(SpanStatusCode.ERROR);
  });
});
