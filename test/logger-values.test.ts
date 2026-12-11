// Values that break naive loggers: circular references, BigInt, binary data, errors with
// causes, huge or deep values, throwing getters, and the req and res serializers.
import { describe, expect, test } from 'bun:test';
import { Logger } from 'bunavel/logger';

function lines(options: Parameters<typeof Logger.create>[0] = {}) {
  const out: string[] = [];
  const logger = Logger.create({
    format: 'json',
    buffer: false,
    ...options,
    destination: { write: (chunk: string) => void out.push(chunk) },
  });
  const json = () =>
    out
      .join('')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));

  return { logger, out, json };
}

describe('values that break naive loggers', () => {
  test('circular references, BigInt, binary, Maps, Sets, Dates, functions, symbols', () => {
    const { logger, json } = lines();
    const loop: Record<string, unknown> = { name: 'loop' };

    loop.self = loop;
    logger.info('values', {
      loop,
      big: 2n ** 70n,
      buf: Buffer.from('hello'),
      bytes: new Uint8Array(100),
      map: new Map([['k', 1]]),
      set: new Set([1, 2]),
      date: new Date(0),
      fn: function named() {},
      sym: Symbol('s'),
      nan: Number.NaN,
    });
    const [l] = json();

    expect(l.loop).toEqual({ name: 'loop', self: '[Circular]' });
    expect(l.big).toBe('1180591620717411303424');
    expect(l.buf).toBe('[Buffer 5 bytes: 68656c6c6f]');
    expect(l.bytes).toStartWith('[Uint8Array 100 bytes: 0000');
    expect(l.map).toEqual({ k: 1 });
    expect(l.set).toEqual([1, 2]);
    expect(l.date).toBe('1970-01-01T00:00:00.000Z');
    expect(l.fn).toBe('[Function named]');
    expect(l.sym).toBe('Symbol(s)');
    expect(l.nan).toBe('NaN');
  });

  test('errors: cause chains, AggregateError, own fields, cycles, non-Error throws', () => {
    const { logger, json } = lines();
    const root = Object.assign(new Error('root'), { code: 'E_ROOT' });
    const agg = new AggregateError([new RangeError('one'), 'two'], 'many', { cause: root });

    logger.error('agg', agg);
    const cyclic = new Error('cyclic');

    (cyclic as { cause?: unknown }).cause = cyclic;
    logger.error('cycle', cyclic);
    logger.error({ err: 'just a string' }, 'string thrown');
    const [a, b] = json();

    expect(a.err.type).toBe('AggregateError');
    expect(a.err.errors[0]).toMatchObject({ type: 'RangeError', message: 'one' });
    expect(a.err.errors[1]).toEqual({ type: 'string', message: 'two' });
    expect(a.err.cause).toMatchObject({ type: 'Error', message: 'root', code: 'E_ROOT' });
    expect(b.err.cause).toBe('[Circular]');
  });

  test('huge strings, wide arrays and objects, deep nesting are cut', () => {
    const { logger, json } = lines({
      limits: { maxStringLength: 10, maxArrayLength: 3, maxKeys: 2, maxDepth: 2 },
    });
    const wide: Record<string, number> = { a: 1, b: 2, c: 3, d: 4 };

    logger.info('x'.repeat(50), {
      s: 'y'.repeat(50),
      arr: [1, 2, 3, 4, 5],
      deep: { one: { two: { three: 1 } } },
    });
    logger.info('wide', { wide });
    const [a, b] = json();

    expect(a.msg).toBe('xxxxxxxxxx…[+40 chars]');
    expect(a.s).toBe('yyyyyyyyyy…[+40 chars]');
    expect(a.arr).toEqual([1, 2, 3, '… 2 more']);
    expect(a.deep).toEqual({ one: { two: '[Object]' } });
    expect(b.wide).toEqual({ a: 1, b: 2, '…': '2 more keys' });
  });

  test('throwing getters, toJSON and serializers never break the line', () => {
    const { logger, json } = lines({
      serializers: {
        user: (u) => ({ id: (u as { id: number }).id }),
        broken: () => {
          throw new Error('nope');
        },
      },
    });
    const evil = {
      get bad() {
        throw new Error('getter');
      },
    };

    logger.info('evil', {
      evil,
      user: { id: 1, password: 'p' },
      broken: 1,
      when: { toJSON: () => 'json!' },
    });
    const [l] = json();

    expect(l.evil).toEqual({ bad: '[Unreadable: getter]' });
    expect(l.user).toEqual({ id: 1 });
    expect(l.broken).toBe('[Serializer failed: nope]');
    expect(l.when).toBe('json!');
  });

  test('req and res serializers', () => {
    const { logger, json } = lines();
    const req = new Request('http://x/p?q=1', {
      headers: { authorization: 'Bearer t', accept: '*/*' },
    });

    logger.info('req', {
      req,
      res: new Response('ok', { status: 201, headers: { 'set-cookie': 'a=b' } }),
    });
    const [l] = json();

    expect(l.req).toEqual({
      method: 'GET',
      url: '/p?q=1',
      headers: { authorization: '[redacted]', accept: '*/*' },
    });
    expect(l.res).toMatchObject({ status: 201, headers: { 'set-cookie': '[redacted]' } });
  });
});
