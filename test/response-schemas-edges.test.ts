// Response schema edges: which values skip the schema (exactly those toResponse() doesn't send
// as JSON), empty bodies, headers on a failure, and the errors raised at boot.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { Bunavel, Controller, Get, Module, Sse, type Application, type Ctx } from 'bunavel';

const User = z.object({ id: z.number(), name: z.string() });
const row = { id: 1, name: 'Ada', passwordHash: 'secret' };

@Controller()
class EdgesController {
  @Get('/raw', { response: User })
  raw() {
    return Response.json(row);
  }

  @Get('/bytes', { response: User })
  bytes() {
    return new TextEncoder().encode('bytes');
  }

  @Get('/empty', { response: User })
  empty() {
    return undefined;
  }

  @Get('/text', { response: z.string().transform((s) => s.toUpperCase()) })
  text() {
    return 'shout';
  }

  @Get('/headers', { response: User })
  headers(ctx: Ctx<'/headers'>) {
    ctx.header('x-kept', '1');
    ctx.header('etag', '"abc"');

    return { id: 'bad' };
  }

  // Sent as JSON (an object of indexes), so it must not skip the schema.
  @Get('/floats', { response: User })
  floats() {
    return new Float32Array([1, 2]);
  }

  // An async-iterable result object is still a JSON body on a plain route.
  @Get('/iterable', { response: User })
  iterable() {
    return { ...row, async *[Symbol.asyncIterator]() {} };
  }

  @Get('/empty-200', { response: User })
  empty200(ctx: Ctx<'/empty-200'>) {
    ctx.status(200);

    return null;
  }

  @Get('/empty-mapped', { response: { 200: User } })
  emptyMapped(ctx: Ctx<'/empty-mapped'>) {
    ctx.status(200);

    return null;
  }
}

@Module({ controllers: [EdgesController] })
class EdgesModule {}

let app: Application;

beforeAll(async () => {
  app = await Bunavel.create(EdgesModule);

  app.onUnhandledError = () => {};
});

afterAll(async () => {
  await app.close();
});

const get = (path: string) => app.handle(path);

describe('what runs through the schema', () => {
  test('Responses, bytes and empty values are sent as they are', async () => {
    expect(await (await get('/raw')).json()).toEqual(row);
    expect(await (await get('/bytes')).text()).toBe('bytes');
    expect((await get('/empty')).status).toBe(204);
  });

  test("a string goes through the schema and its output is what's sent", async () => {
    expect(await (await get('/text')).text()).toBe('SHOUT');
  });

  test('typed arrays other than Uint8Array are JSON, so they run through the schema', async () => {
    expect((await get('/floats')).status).toBe(500);
  });

  test('an async-iterable result object is serialized, not skipped', async () => {
    const res = await get('/iterable');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 1, name: 'Ada' });
  });

  test('a single schema skips an empty body at a 2xx status; a map checks it', async () => {
    const res = await get('/empty-200');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
    expect((await get('/empty-mapped')).status).toBe(500);
  });

  test("a failure keeps ctx headers except the body's own", async () => {
    const res = await get('/headers');

    expect(res.status).toBe(500);
    expect(res.headers.get('x-kept')).toBe('1');
    expect(res.headers.get('etag')).toBeNull();
  });
});

describe('at boot', () => {
  test('a response schema on an @Sse() route is an error', async () => {
    @Controller()
    class Events {
      @Sse('/events', { response: User })
      async *events() {
        yield 1;
      }
    }

    @Module({ controllers: [Events] })
    class EventsModule {}

    const created = Bunavel.create(EventsModule).then((a) => a.handle('/events'));

    await expect(created).rejects.toThrow("a response schema can't apply to it");
  });

  test('a map keyed by something other than a status code is an error, naming the route', async () => {
    @Controller()
    class Bad {
      @Get('/x', { response: { 2000: User } })
      x() {
        return row;
      }
    }

    @Module({ controllers: [Bad] })
    class BadModule {}

    await expect(Bunavel.create(BadModule).then((a) => a.handle('/x'))).rejects.toThrow(
      'Bad.x: response schemas are keyed by status code',
    );
  });

  test('status keys outside 100-599 are an error', async () => {
    @Controller()
    class Out {
      @Get('/x', { response: { 600: User } })
      x() {
        return row;
      }
    }

    @Module({ controllers: [Out] })
    class OutModule {}

    await expect(Bunavel.create(OutModule).then((a) => a.handle('/x'))).rejects.toThrow(
      "Out.x: response schemas are keyed by status code (100-599), got '600'",
    );
  });
});
