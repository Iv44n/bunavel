// GenAI recognition's parts on their own: the SSE parser's chunk boundaries, limits and cost,
// and observed streams ending their call however they end.
import { describe, expect, test } from 'bun:test';
import { MAX_EVENT_CHARS } from '../packages/telemetry/src/gen-ai/gen-ai.constants';
import { SseParser } from '../packages/telemetry/src/gen-ai/sse-parser';
import {
  observeStream,
  type StreamOutcome,
} from '../packages/telemetry/src/gen-ai/utils/observe-stream';

describe('SseParser', () => {
  const parse = (chunks: string[]) => {
    const events: Array<[string | undefined, string]> = [];
    const parser = new SseParser((name, data) => events.push([name, data]));
    const encoder = new TextEncoder();

    for (const c of chunks) parser.push(encoder.encode(c));

    parser.end();

    return events;
  };

  test('events split anywhere across chunks, LF, CRLF and CR line ends', () => {
    const text =
      'event: a\r\ndata: {"x":1}\r\n\r\n: comment\ndata: one\ndata: two\n\nevent:b\rdata:3\r\r';

    for (let size = 1; size <= text.length; size++) {
      const chunks: string[] = [];

      for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));

      expect(parse(chunks)).toEqual([
        ['a', '{"x":1}'],
        [undefined, 'one\ntwo'],
        ['b', '3'],
      ]);
    }
  });

  test('a multi-byte character split between chunks', () => {
    const bytes = new TextEncoder().encode('data: "héllo"\n\n');
    const events: string[] = [];
    const parser = new SseParser((_, data) => events.push(data));

    parser.push(bytes.slice(0, 9));
    parser.push(bytes.slice(9));
    expect(events).toEqual(['"héllo"']);
  });

  test('the last event without a blank line is dispatched at the end', () => {
    expect(parse(['data: last'])).toEqual([[undefined, 'last']]);
  });

  test('an oversized event is skipped and the next one still parsed', () => {
    const big = 'x'.repeat(MAX_EVENT_CHARS + 10);

    expect(parse([`data: ${big.slice(0, 1000)}`, big, '\n\ndata: ok\n\n'])).toEqual([
      [undefined, 'ok'],
    ]);
    expect(parse([`data: ${big}\n`, `data: more\n\ndata: ok\n\n`])).toEqual([[undefined, 'ok']]);
  });
});

describe('SseParser cost', () => {
  test('a long line in small chunks stays linear', () => {
    const line = `data: ${'x'.repeat(MAX_EVENT_CHARS - 100)}\n\n`;
    const bytes = new TextEncoder().encode(line);
    const events: string[] = [];
    const parser = new SseParser((_, data) => events.push(data));
    const t0 = performance.now();

    for (let i = 0; i < bytes.length; i += 64) parser.push(bytes.subarray(i, i + 64));

    const ms = performance.now() - t0;

    expect(events).toHaveLength(1);
    expect(events[0]!.length).toBe(MAX_EVENT_CHARS - 100);
    // Quadratic scanning took about 500 ms here; linear takes a few.
    expect(ms).toBeLessThan(150);
  });
});

describe('observeStream', () => {
  test('a stream dropped unread ends its call once collected', async () => {
    const outcomes: StreamOutcome['kind'][] = [];

    (() => {
      observeStream(
        new ReadableStream<Uint8Array>({ pull() {} }),
        () => {},
        (o) => outcomes.push(o.kind),
      );
    })();

    for (let i = 0; i < 50 && outcomes.length === 0; i++) {
      Bun.gc(true);
      await Bun.sleep(10);
    }

    expect(outcomes).toEqual(['abandoned']);
  });

  test('a cancel reaches the source; an error ends it failed', async () => {
    let cancelled: unknown;
    const outcomes: StreamOutcome['kind'][] = [];
    const s = observeStream(
      new ReadableStream<Uint8Array>({ cancel: (r) => void (cancelled = r) }),
      () => {},
      (o) => outcomes.push(o.kind),
    );

    await s.cancel('stop');
    expect(cancelled).toBe('stop');

    const failing = observeStream(
      new ReadableStream<Uint8Array>({ pull: (c) => c.error(new Error('boom')) }),
      () => {},
      (o) => outcomes.push(o.kind),
    );

    await expect(new Response(failing).text()).rejects.toThrow('boom');
    expect(outcomes).toEqual(['cancelled', 'error']);
  });
});
