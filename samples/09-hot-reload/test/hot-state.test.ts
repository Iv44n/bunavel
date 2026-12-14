import { describe, expect, spyOn, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { hotState } from '../src/common/hot-state';

// Hot state lives on globalThis for the whole test process, as it does for a --hot process, so
// these tests compare before/after values instead of expecting a clean slate.
type Status = { version: string; visits: Record<string, number> };
type Ticker = { handle?: ReturnType<typeof setInterval> };

describe('hotState()', () => {
  test('initialises a key once and hands back the same value', () => {
    const first = hotState('hot-state-test', () => ({ n: 1 }));
    const second = hotState('hot-state-test', () => ({ n: 2 }));

    expect(second).toBe(first);
    expect(second).toEqual({ n: 1 });
  });
});

describe('two app instances in one process (what a --hot reload does)', () => {
  test('visit counts outlive the app that recorded them', async () => {
    await using before = await Test.createTestingModule(AppModule).compile();
    const start = (await request(before).get('/').json<Status>()).visits.home ?? 0;

    await request(before)
      .post('/visits/home')
      .expect(200, { page: 'home', count: start + 1 });
    await request(before)
      .post('/visits/home')
      .expect(200, { page: 'home', count: start + 2 });

    // The "reload": a new container, new providers, the old app left open as --hot leaves it.
    await using after = await Test.createTestingModule(AppModule).compile();
    const status = await request(after).get('/').expect(200).json<Status>();

    expect(status).toMatchObject({ version: 'v1', visits: { home: start + 2 } });
  });

  test('the new ticker stops the previous instance interval', async () => {
    const clear = spyOn(globalThis, 'clearInterval');

    try {
      await using first = await Test.createTestingModule(AppModule).compile();
      const oldHandle = hotState<Ticker>('ticker', () => ({})).handle;

      expect(first).toBeDefined();
      expect(oldHandle).toBeDefined();

      await using second = await Test.createTestingModule(AppModule).compile();
      const newHandle = hotState<Ticker>('ticker', () => ({})).handle;

      expect(second).toBeDefined();
      expect(clear).toHaveBeenCalledWith(oldHandle);
      expect(newHandle).toBeDefined();
      expect(newHandle).not.toBe(oldHandle);
    } finally {
      clear.mockRestore();
    }
  });
});
