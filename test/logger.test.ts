// The logger on its own: levels, argument styles, formats, serializers, limits, redaction,
// child loggers and interop destinations.
import { describe, expect, test } from 'bun:test';
import { Logger } from 'bunavel/logger';
import { createTestLogger } from 'bunavel/logger/testing';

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

describe('levels', () => {
  test('lines below the level are not written; silent writes nothing', () => {
    const { logger, json } = lines({ level: 'warn' });

    logger.info('no');
    logger.debug('no');
    logger.warn('yes');
    logger.error('yes too');
    expect(json().map((l) => l.msg)).toEqual(['yes', 'yes too']);
    logger.level = 'silent';
    logger.fatal('nothing');
    expect(json()).toHaveLength(2);
    expect(logger.isLevelEnabled('fatal')).toBe(false);
  });

  test('a disabled level never looks at its arguments', () => {
    const { logger } = lines({ level: 'info' });
    let read = 0;
    const tricky = {
      get value() {
        read++;

        return 1;
      },
    };

    logger.debug('x', tricky);
    logger.trace(tricky);
    expect(read).toBe(0);
  });

  test('LOG_LEVEL is the default level; a bad level fails at setup', () => {
    const before = process.env.LOG_LEVEL;

    process.env.LOG_LEVEL = 'error';

    try {
      expect(Logger.create({ destination: { write() {} } }).level).toBe('error');
    } finally {
      if (before === undefined) delete process.env.LOG_LEVEL;
      else process.env.LOG_LEVEL = before;
    }

    expect(() => Logger.create({ level: 'loud' as never })).toThrow('level must be one of');
  });
});

describe('json format', () => {
  test('stable keys: time, level, context, msg, fields, err', () => {
    const { logger, json } = lines({ base: { service: 'api' } });

    logger.child('Users').error('failed', new Error('boom'), { userId: 7 });
    const [line] = json();

    expect(Object.keys(line)).toEqual([
      'time',
      'level',
      'context',
      'msg',
      'service',
      'userId',
      'err',
    ]);
    expect(line.level).toBe('error');
    expect(line.err.type).toBe('Error');
    expect(line.err.message).toBe('boom');
    expect(line.err.stack).toContain('Error: boom');
    expect(new Date(line.time).toISOString()).toBe(line.time);
  });

  test('console and pino argument styles', () => {
    const { logger, json } = lines();

    logger.info({ a: 1 }, 'fields first');
    logger.info('took', 12, 'ms');
    logger.error(new TypeError('alone'));
    logger.warn({ err: new Error('inside'), b: 2 }, 'err key');
    const [a, b, c, d] = json();

    expect(a).toMatchObject({ msg: 'fields first', a: 1 });
    expect(b.msg).toBe('took 12 ms');
    expect(c).toMatchObject({ msg: 'alone', err: { type: 'TypeError' } });
    expect(d).toMatchObject({ msg: 'err key', b: 2, err: { message: 'inside' } });
  });

  test('epoch timestamps', () => {
    const { logger, json } = lines({ timestamp: 'epoch' });

    logger.info('x');
    expect(typeof json()[0].time).toBe('number');
  });
});

describe('redaction', () => {
  test('configured paths, wildcards, secret-named keys and credentials in texts', () => {
    const { logger, json } = lines({ redact: ['user.ssn', '*.pin', 'items.*.card'] });

    logger.info('login postgres://admin:hunter2@db:5432/app with token=abc123', {
      user: { name: 'ann', ssn: '123', password: 'p' },
      wallet: { pin: '0000' },
      items: [{ card: '4111' }],
      apiKey: 'k',
      authorization: 'Basic dXNlcjpwYXNz',
      monkey: 'not a secret',
    });
    logger.error('failed', new Error('connect to redis://:s3cret@cache failed'));
    const [a, b] = json();

    expect(a.msg).toBe('login postgres://[redacted]@db:5432/app with token=[redacted]');
    expect(a.user).toEqual({ name: 'ann', ssn: '[redacted]', password: '[redacted]' });
    expect(a.wallet).toEqual({ pin: '[redacted]' });
    expect(a.items).toEqual([{ card: '[redacted]' }]);
    expect(a.apiKey).toBe('[redacted]');
    expect(a.authorization).toBe('[redacted]');
    expect(a.monkey).toBe('not a secret');
    expect(b.err.message).toBe('connect to redis://[redacted]@cache failed');
    expect(b.err.stack).not.toContain('s3cret');
  });

  test('a custom censor; redaction off', () => {
    const a = lines({ redact: { censor: '***' } });

    a.logger.info('x', { password: 'p' });
    expect(a.json()[0].password).toBe('***');
    const b = lines({ redact: false });

    b.logger.info('token=abc', { password: 'p' });
    expect(b.json()[0]).toMatchObject({ msg: 'token=abc', password: 'p' });
  });
});

describe('pretty format', () => {
  test('time, level, context, fields, error stack and causes', () => {
    const out: string[] = [];
    const logger = Logger.create({
      format: 'pretty',
      colors: false,
      buffer: false,
      destination: { write: (c: string) => void out.push(c) },
    });

    logger
      .child('Billing')
      .error('charge failed', new Error('outer', { cause: new Error('inner') }), {
        orderId: 9,
        note: 'two words',
        meta: { a: 1 },
      });
    const text = out.join('');

    expect(text).toMatch(
      /^\d\d:\d\d:\d\d\.\d{3} ERROR \[Billing\] charge failed orderId=9 note="two words" meta=/,
    );
    expect(text).toContain('Error: outer');
    expect(text).toContain('Caused by:');
    expect(text).toContain('Error: inner');
  });

  test('colours when asked', () => {
    const out: string[] = [];
    const logger = Logger.create({
      format: 'pretty',
      colors: true,
      buffer: false,
      destination: { write: (c: string) => void out.push(c) },
    });

    logger.warn('careful');
    expect(out.join('')).toContain('\x1b[33mWARN');
  });
});

describe('child loggers and context', () => {
  test('bindings stack; a child with a context binding', () => {
    const { logger, json } = lines();
    const a = logger.child({ tenant: 't1' });
    const b = a.child({ context: 'Jobs', worker: 2 });

    b.info('hi');
    expect(json()[0]).toMatchObject({ context: 'Jobs', tenant: 't1', worker: 2, msg: 'hi' });
  });

  test('assign() outside a call changes nothing', () => {
    const { logger } = createTestLogger();

    expect(logger.assign({ userId: 1 })).toBe(false);
  });
});

describe('interop destinations', () => {
  test('a pino-like logger gets (fields, msg)', () => {
    const calls: unknown[][] = [];
    const pinoLike = {
      levels: { values: {} },
      child() {
        return this;
      },
      info: (...a: unknown[]) => void calls.push(['info', ...a]),
      warn: (...a: unknown[]) => void calls.push(['warn', ...a]),
      error: (...a: unknown[]) => void calls.push(['error', ...a]),
    };
    const logger = Logger.create({ destination: pinoLike });

    logger.child('Svc').warn('careful', { password: 'x', n: 1 });
    expect(calls).toEqual([['warn', { context: 'Svc', password: '[redacted]', n: 1 }, 'careful']]);
  });

  test('a console-like object gets formatted lines', () => {
    const calls: unknown[][] = [];
    const consoleLike = {
      info: (...a: unknown[]) => void calls.push(['info', ...a]),
      warn: (...a: unknown[]) => void calls.push(['warn', ...a]),
      error: (...a: unknown[]) => void calls.push(['error', ...a]),
      debug: (...a: unknown[]) => void calls.push(['debug', ...a]),
    };
    const logger = Logger.create({ format: 'json', level: 'trace', destination: consoleLike });

    logger.trace('t');
    logger.fatal('f');
    expect(calls.map((c) => c[0])).toEqual(['debug', 'error']);
    expect(JSON.parse(calls[1]![1] as string)).toMatchObject({ level: 'fatal', msg: 'f' });
  });
});

describe('testing capture', () => {
  test('createTestLogger records sanitized records', () => {
    const { logger, logs } = createTestLogger();

    logger.child('A').info('hello', { secret: 's' });
    expect(logs.find('hello')).toMatchObject({
      context: 'A',
      level: 'info',
      fields: { secret: '[redacted]' },
    });
    expect(logs.atLeast('warn')).toHaveLength(0);
    expect(logs.text()).toContain('"msg":"hello"');
    logs.clear();
    expect(logs.records).toHaveLength(0);
  });
});

describe('field names', () => {
  test('keys named like Object.prototype members are plain fields', () => {
    const { logger, json } = lines();

    logger.info('proto', { constructor: 'c', toString: 't', hasOwnProperty: 'h' });
    expect(json()[0]).toMatchObject({ constructor: 'c', toString: 't', hasOwnProperty: 'h' });
  });
});
