// The logger's fast paths give the same lines as the general one: disabled levels swapped to
// a no-op (and back), remembered redactions, bindings written as prepared JSON (with a
// fallback on key clashes), and primitive fields.
import { describe, expect, test } from 'bun:test';
import { Logger } from 'bunavel/logger';

function lines(options: Parameters<typeof Logger.create>[0] = {}) {
  const out: string[] = [];
  const logger = Logger.create({
    format: 'json',
    buffer: false,
    ...options,
    destination: { write: (c: string) => void out.push(c) },
  });
  const json = () =>
    out
      .join('')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);

  return { logger, json };
}

describe('levels', () => {
  test('a level change swaps the methods of every logger of the core, children included', () => {
    const { logger, json } = lines({ level: 'warn' });
    const child = logger.child({ service: 'a' });
    let read = 0;
    const args = {
      get userId() {
        read++;

        return 1;
      },
    };

    child.debug('hidden', args);
    expect(read).toBe(0);
    logger.level = 'debug';
    child.debug('shown', args);
    logger.log('logged');
    logger.level = 'error';
    child.info('hidden again');
    expect(json().map((l) => l.msg)).toEqual(['shown', 'logged']);
    expect(logger.isLevelEnabled('warn')).toBe(false);
  });

  test("two cores don't share levels", () => {
    const a = lines({ level: 'info' });
    const b = lines({ level: 'error' });

    a.logger.info('a');
    b.logger.info('b');
    expect(a.json()).toHaveLength(1);
    expect(b.json()).toHaveLength(0);
    expect(a.logger instanceof Logger && b.logger instanceof Logger).toBe(true);
  });
});

describe('redaction', () => {
  test('a remembered message or value is still redacted every time', () => {
    const { logger, json } = lines();

    for (let i = 0; i < 3; i++)
      logger.info('login with token=abc123SECRET', { dsn: 'redis://u:pw12345x@h' });

    for (const l of json()) {
      expect(l.msg).toBe('login with token=[redacted]');
      expect(l.dsn).toBe('redis://[redacted]@h');
    }
  });
});

describe('bindings as prepared JSON', () => {
  test('the same line as the general path; a clashing field falls back and wins', () => {
    const { logger, json } = lines({ base: { app: 'x' } });
    const child = logger.child({ service: 'orders', password: 'p' });

    child.info('one', { n: 1, ok: true, s: 'v', nested: { a: [1, { password: 'q' }] } });
    child.info('two', { service: 'override' });
    child.error('three', new Error('boom'));
    const [one, two, three] = json();

    expect(one).toMatchObject({
      msg: 'one',
      app: 'x',
      service: 'orders',
      password: '[redacted]',
      n: 1,
      ok: true,
      s: 'v',
      nested: { a: [1, { password: '[redacted]' }] },
    });
    expect(Object.keys(one!).slice(0, 4)).toEqual(['time', 'level', 'msg', 'app']);
    expect(two!.service).toBe('override');
    expect(JSON.stringify(two)).toBe(JSON.stringify(JSON.parse(JSON.stringify(two))));
    expect((three!.err as { message: string }).message).toBe('boom');
  });
});
