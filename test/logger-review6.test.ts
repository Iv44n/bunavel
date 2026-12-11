// Regressions from the sixth review: access-log bytes don't break a file slice's 206,
// separated session ids are secret, `__proto__` is a field like any other, and cause chains
// with throwing getters can't fail a line.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module } from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { isSecretKey } from '../packages/core/src/internal';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

function lines() {
  const out: string[] = [];
  const logger = Logger.create({
    format: 'json',
    buffer: false,
    destination: { write: (c: string) => void out.push(c) },
  });

  return { logger, raw: () => out.join('').trim().split('\n').filter(Boolean) };
}

@Controller('/f')
class F {
  @Get('/slice')
  slice() {
    return new Response(Bun.file(import.meta.path).slice(0, 10));
  }
  @Get('/text')
  text() {
    return new Response('twelve chars', { headers: { 'content-length': '12' } });
  }
}

describe('access-log bytes', () => {
  test("don't read a file slice's headers: its implicit 206 stays; other responses still get bytes", async () => {
    await Bun.file(import.meta.path).text(); // Bun knows the file's size
    @Module({
      imports: [LoggerModule.forRoot(testLoggerOptions({ accessLog: { http: { bytes: true } } }))],
      controllers: [F],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    const logs = captureLogs(app.get(Logger));
    const server = await app.listen({ port: 0, hostname: '127.0.0.1' });
    const res = await fetch(`http://127.0.0.1:${server.port}/f/slice`);

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-9/*');
    await res.text();
    await (await fetch(`http://127.0.0.1:${server.port}/f/text`)).text();
    expect(logs.find('GET /f/text 200')!.fields.bytes).toBe(12);
  });
});

describe('session ids', () => {
  test('with a separator before `id`', () => {
    for (const k of ['sessionId', 'session_id', 'session-id', 'session.id', 'SESSION__ID'])
      expect(`${k}: ${isSecretKey(k)}`).toBe(`${k}: true`);
  });
});

describe('`__proto__` keys', () => {
  test('are written as fields, at the top level and nested, on both paths', () => {
    for (const viaTap of [false, true]) {
      const { logger, raw } = lines();

      if (viaTap) captureLogs(logger);

      logger.info('m', JSON.parse('{"__proto__": "top", "o": {"__proto__": "nested"}}'));
      const line = JSON.parse(raw()[0]!);

      expect(Object.getOwnPropertyDescriptor(line, '__proto__')?.value).toBe('top');
      expect(Object.getOwnPropertyDescriptor(line.o, '__proto__')?.value).toBe('nested');
    }
  });
});

describe('cause chains', () => {
  test('a throwing cause getter past the depth limit, and throwing errors getters, cost nothing', () => {
    const { logger, raw } = lines();
    let deep: Error = new Error('root');

    for (let i = 0; i < 12; i++) deep = new Error(`level ${i}`, { cause: deep });

    let last: Error = deep;

    while (last.cause instanceof Error && last.cause.cause instanceof Error) last = last.cause;

    Object.defineProperty(last, 'cause', {
      get() {
        throw new Error('getter');
      },
    });
    const agg = new AggregateError([], 'agg');

    Object.defineProperty(agg, 'errors', {
      get() {
        throw new Error('errors getter');
      },
    });
    expect(() => logger.error('deep', deep)).not.toThrow();
    expect(() => logger.error('agg', agg)).not.toThrow();
    expect(raw().map((l) => JSON.parse(l).msg)).toEqual(['deep', 'agg']);
  });
});
