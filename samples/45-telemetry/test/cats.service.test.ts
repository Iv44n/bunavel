import { describe, expect, test } from 'bun:test';
import { InMemorySpanExporter, Telemetry, TelemetryModule } from 'bunavel/telemetry';
import { Test } from 'bunavel/testing';
import { CatsRepository } from '../src/cats/cats.repository';
import { CatsService } from '../src/cats/cats.service';

describe('CatsService (unit)', () => {
  test('@Span() methods are traced when called directly, outside a request', async () => {
    const spans = new InMemorySpanExporter();

    // metrics: false hands out instruments that record nothing, so the service needs no change.
    await using app = await Test.createTestingModule({
      imports: [TelemetryModule.forRoot({ tracing: { exporter: spans }, metrics: false })],
      providers: [CatsRepository, CatsService],
    }).compile();
    const cats = app.get(CatsService);

    await cats.adopt(2, 'Ann');
    await app.get(Telemetry).forceFlush();

    const adopt = spans.find('cats.adopt');
    const findOne = spans.find('CatsService.findOne');

    // No request: cats.adopt is the root of its own trace.
    expect(adopt).toBeDefined();
    expect(adopt?.parentSpanId).toBeUndefined();
    expect(findOne?.parentSpanId).toEqual(adopt?.spanId);
    expect(spans.find('db.cats.find')?.parentSpanId).toEqual(findOne?.spanId);
  });

  test('with tracing and metrics off, the service runs unchanged', async () => {
    await using app = await Test.createTestingModule({
      imports: [TelemetryModule.forRoot({ tracing: false, metrics: false })],
      providers: [CatsRepository, CatsService],
    }).compile();

    expect((await app.get(CatsService).findOne(1)).name).toBe('Tom');
  });
});
