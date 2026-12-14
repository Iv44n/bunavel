import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Server } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Sse,
  formatSse,
  sse,
  type Application,
  type Ctx,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const log: string[] = [];

/** An iterator whose next() never settles: only return() can end it. */
function stuck(name: string): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<unknown>>(() => {}),
      return: async () => {
        log.push(`${name} returned`);

        return { done: true, value: undefined };
      },
    }),
  };
}

@Controller('/sse')
class CancelController {
  @Sse('/parked', { keepAlive: false })
  async *parked(ctx: Ctx<'/parked'>) {
    try {
      yield 'ready';
      await new Promise((resolve) => ctx.signal.addEventListener('abort', resolve));
    } finally {
      log.push(`parked closed (aborted=${ctx.signal.aborted})`);
    }
  }

  @Sse('/stuck', { keepAlive: false })
  stuck() {
    return stuck('stuck');
  }

  @Sse('/named')
  async *named() {
    yield { event: 'done' };
  }

  @Get('/no-iterator')
  noIterator(ctx: Ctx<'/no-iterator'>) {
    const source = {
      [Symbol.asyncIterator](): AsyncIterator<unknown> {
        throw new Error('no iterator');
      },
    };

    return sse(ctx, source, {}, (e) => log.push(`error: ${(e as Error).message}`));
  }
}

@Module({ controllers: [CancelController] })
class CancelModule {}

let app: Application;
let server: Server<unknown>;

beforeAll(async () => {
  app = await Bunavel.create(CancelModule);
  server = await listenLocal(app);
});

afterAll(async () => {
  await app.close();
});

async function until(check: () => boolean, ms = 1000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out; log: ${JSON.stringify(log)}`);

    await Bun.sleep(5);
  }
}

const transports = [
  ['live', (path: string) => fetch(`${server.url.href}${path.slice(1)}`)],
  ['app.handle', (path: string) => app.handle(path)],
] as const;

describe.each(transports)('SSE cancel (%s)', (_, get) => {
  test('reader.cancel() aborts ctx.signal and stops a source parked on it', async () => {
    log.length = 0;
    const res = await get('/sse/parked');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';

    while (!seen.includes('ready')) seen += decoder.decode((await reader.read()).value);

    await reader.cancel();
    await until(() => log.length > 0);
    expect(log).toEqual(['parked closed (aborted=true)']);
  });

  test("reader.cancel() returns a source whose next() hasn't settled", async () => {
    log.length = 0;
    const res = await get('/sse/stuck');
    const reader = res.body!.getReader();

    expect(new TextDecoder().decode((await reader.read()).value)).toBe(':\n\n');
    await reader.cancel();
    await until(() => log.length > 0);
    expect(log).toEqual(['stuck returned']);
  });

  test('a named event without data still carries a data line', async () => {
    expect(await (await get('/sse/named')).text()).toBe(':\n\nevent: done\ndata:\n\n');
  });
});

describe('formatSse() without data', () => {
  test('a named event gets an empty data line; other field-only messages do not', () => {
    expect(formatSse({ event: 'done' })).toBe('event: done\ndata:\n\n');
    expect(formatSse({ type: 'done', id: 3 })).toBe('event: done\nid: 3\ndata:\n\n');
    expect(formatSse({ id: 3 })).toBe('id: 3\n\n');
    expect(formatSse({ retry: 10 })).toBe('retry: 10\n\n');
    expect(formatSse({ comment: 'x' })).toBe(': x\n\n');
  });
});

/** Reads until the body ends: whether it ends within `ms`. */
async function ends(reader: { read(): Promise<{ done?: boolean }> }, ms = 1000): Promise<boolean> {
  const timeout = Bun.sleep(ms).then(() => 'timeout' as const);

  for (;;) {
    const r = await Promise.race([reader.read(), timeout]);

    if (r === 'timeout') return false;

    if (r.done) return true;
  }
}

describe('SSE abort without cancel', () => {
  test('a request signal that aborts in-process ends the body for its reader', async () => {
    log.length = 0;
    const client = new AbortController();
    const res = await app.handle('/sse/parked', { signal: client.signal });
    const reader = res.body!.getReader();

    expect(new TextDecoder().decode((await reader.read()).value)).toContain(':');
    client.abort();
    expect(await ends(reader)).toBe(true);
    await until(() => log.length > 0);
  });

  test('so does the compressed body useCompression() reads from it', async () => {
    @Module({ controllers: [CancelController] })
    class Compressed {}
    const compressed = (await Bunavel.create(Compressed)).useCompression();

    try {
      log.length = 0;
      const client = new AbortController();
      const res = await compressed.handle('/sse/parked', {
        signal: client.signal,
        headers: { 'accept-encoding': 'gzip' },
      });

      expect(res.headers.get('content-encoding')).toBe('gzip');
      const reader = res.body!.getReader();

      await reader.read();
      client.abort();
      expect(await ends(reader)).toBe(true);
      await until(() => log.length > 0);
    } finally {
      await compressed.close();
    }
  });
});

test('a source whose iterator() throws is reported once', async () => {
  log.length = 0;
  const res = await app.handle('/sse/no-iterator');

  expect(await res.text()).toBe('');
  await Bun.sleep(20);
  expect(log).toEqual(['error: no iterator']);
});
