// How a traced Redis connection's db.namespace follows SELECT, MULTI, EXEC and DISCARD.
import { describe, expect, test } from 'bun:test';
import { RedisNamespace } from '../packages/redis/src/utils/redis-namespace';

function tracker() {
  const attributes = { 'db.system.name': 'redis', 'db.namespace': '0' };
  const ns = new RedisNamespace(attributes);
  const send = (command: string, reply: unknown, index?: string) =>
    ns.track(command, index, Promise.resolve(reply));

  return { ns, send, current: () => attributes['db.namespace'] };
}

describe('RedisNamespace', () => {
  test('a SELECT takes effect once it succeeds; a failed one changes nothing', async () => {
    const { ns, send, current } = tracker();

    await send('SELECT', 'OK', '3');
    expect(current()).toBe('3');

    const refused = ns.track('SELECT', '99', Promise.reject(new Error('ERR DB index')));

    await expect(refused as Promise<unknown>).rejects.toThrow('ERR DB index');
    expect(current()).toBe('3');
  });

  test('a SELECT queued in MULTI takes effect at EXEC, not before', async () => {
    const { send, current } = tracker();

    await send('MULTI', 'OK');
    await send('SET', 'QUEUED');
    await send('SELECT', 'QUEUED', '4');
    await send('GET', 'QUEUED');
    expect(current()).toBe('0');

    await send('EXEC', ['OK', 'OK', 'v']);
    expect(current()).toBe('4');
  });

  test('DISCARD drops a queued SELECT', async () => {
    const { send, current } = tracker();

    await send('MULTI', 'OK');
    await send('SELECT', 'QUEUED', '4');
    await send('DISCARD', 'OK');
    await send('EXEC', null);
    expect(current()).toBe('0');
  });

  test('a queued SELECT that fails at EXEC, or an aborted EXEC, changes nothing', async () => {
    const { ns, send, current } = tracker();

    await send('MULTI', 'OK');
    await send('SET', 'QUEUED');
    await send('SELECT', 'QUEUED', '99');
    await send('EXEC', ['OK', new Error('ERR DB index is out of range')]);
    expect(current()).toBe('0');

    // WATCH saw a change: EXEC replies null.
    await send('MULTI', 'OK');
    await send('SELECT', 'QUEUED', '5');
    await send('EXEC', null);
    expect(current()).toBe('0');

    // EXECABORT: a command was refused while queueing.
    await send('MULTI', 'OK');
    await send('SELECT', 'QUEUED', '6');
    const aborted = ns.track('EXEC', undefined, Promise.reject(new Error('EXECABORT')));

    await expect(aborted as Promise<unknown>).rejects.toThrow('EXECABORT');
    expect(current()).toBe('0');
    // Out of the transaction: a SELECT applies at once again.
    await send('SELECT', 'OK', '7');
    expect(current()).toBe('7');
  });

  test('the last SELECT queued wins, and a reset leaves the transaction', async () => {
    const { ns, send, current } = tracker();

    await send('MULTI', 'OK');
    await send('SELECT', 'QUEUED', '1');
    await send('SELECT', 'QUEUED', '2');
    await send('EXEC', ['OK', 'OK']);
    expect(current()).toBe('2');

    await send('MULTI', 'OK');
    // A new connection: out of the transaction, on the database Bun selects again.
    ns.reset();
    expect(current()).toBe('2');
    await send('SELECT', 'OK', '8');
    expect(current()).toBe('8');
  });

  test('a new connection is on the last database selected; a refused SELECT keeps it', async () => {
    const { ns, send, current } = tracker();

    ns.reset();
    expect(current()).toBe('0');
    await send('SELECT', 'OK', '3');
    const refused = ns.track('SELECT', '99', Promise.reject(new Error('ERR DB index')));

    await expect(refused as Promise<unknown>).rejects.toThrow('ERR DB index');
    expect(current()).toBe('3');
    ns.reset();
    expect(current()).toBe('3');
    // Inside MULTI it counts once EXEC applies it, not when it is queued.
    await send('MULTI', 'OK');
    await send('SELECT', 'QUEUED', '4');
    ns.reset();
    expect(current()).toBe('3');
  });

  test('WATCH inside MULTI is refused, not queued: it takes no reply of EXEC', async () => {
    const { send, current } = tracker();

    await send('MULTI', 'OK');
    await send('SET', 'QUEUED');
    await send('WATCH', new Error('ERR WATCH inside MULTI is not allowed'));
    await send('SELECT', 'QUEUED', '99');
    // Two queued commands, SET and SELECT, and the SELECT failed. Counted with WATCH, its
    // reply would be read from a slot past the end, taken for a success.
    await send('EXEC', ['OK', new Error('ERR DB index is out of range')]);
    expect(current()).toBe('0');

    await send('MULTI', 'OK');
    await send('WATCH', new Error('ERR WATCH inside MULTI is not allowed'));
    await send('SELECT', 'QUEUED', '4');
    await send('EXEC', ['OK']);
    expect(current()).toBe('4');
  });

  test('RESET returns to database 0 and leaves the transaction', async () => {
    const { send, current } = tracker();

    await send('SELECT', 'OK', '3');
    expect(current()).toBe('3');
    await send('RESET', 'RESET');
    expect(current()).toBe('0');

    await send('SELECT', 'OK', '5');
    await send('MULTI', 'OK');
    await send('SELECT', 'QUEUED', '6');
    await send('RESET', 'RESET');
    expect(current()).toBe('0');
    // Out of the transaction: a SELECT applies at once, and EXEC has nothing to apply.
    await send('SELECT', 'OK', '2');
    expect(current()).toBe('2');
    await send('EXEC', new Error('ERR EXEC without MULTI'));
    expect(current()).toBe('2');
  });

  test('RESET returns to database 0 even when the URL selects another; a reconnect to the URL’s', async () => {
    const attributes = { 'db.system.name': 'redis', 'db.namespace': '7' };
    const ns = new RedisNamespace(attributes);

    await ns.track('SELECT', '2', Promise.resolve('OK'));
    expect(attributes['db.namespace']).toBe('2');
    await ns.track('RESET', undefined, Promise.resolve('RESET'));
    expect(attributes['db.namespace']).toBe('0');
    // Bun forgets the SELECT at RESET.
    ns.reset();
    expect(attributes['db.namespace']).toBe('7');
  });
});
