// Response schemas: a route's `response` runs the handler's value through a Standard Schema and
// sends the output; a value that fails is a logged 500 that leaks nothing. Edge cases are in
// response-schemas-edges.test.ts, @Serialize() in response-schemas-serialize.test.ts.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Server } from 'bun';
import * as v from 'valibot';
import { z } from 'zod';
import {
  Bunavel,
  Catch,
  Controller,
  Get,
  Module,
  NotFoundException,
  Post,
  ResponseValidationError,
  UseFilters,
  UseInterceptors,
  type Application,
  type Context,
  type Ctx,
  type ExceptionFilter,
  type Interceptor,
  type StandardSchemaV1,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const User = z.object({ id: z.number(), name: z.string() });
const Created = z.object({ id: z.number() });
const NotFoundBody = z.object({ reason: z.string() });
const row = { id: 1, name: 'Ada', passwordHash: 'secret' };

/** An async Standard Schema: validates on a later tick. */
const AsyncUser: StandardSchemaV1<unknown, { id: number }> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: async (value) => {
      await Bun.sleep(1);
      const id = (value as { id?: unknown }).id;

      return typeof id === 'number' ? { value: { id } } : { issues: [{ message: 'no id' }] };
    },
  },
};

class Envelope implements Interceptor {
  intercept(_ctx: Context, next: () => Promise<unknown>) {
    return next().then((data) => ({ data }));
  }
}

class Status201 implements Interceptor {
  intercept(ctx: Context, next: () => Promise<unknown>) {
    ctx.status(201);

    return next();
  }
}

@Catch(ResponseValidationError)
class ShowIssues implements ExceptionFilter<ResponseValidationError> {
  catch(error: ResponseValidationError, ctx: Context) {
    ctx.status(502);

    return { status: error.responseStatus, issues: error.issues };
  }
}

@Controller()
class UsersController {
  @Get('/user', { response: User })
  user() {
    return row;
  }

  @Get('/async', { response: AsyncUser })
  async asyncSchema() {
    await Bun.sleep(1);

    return row;
  }

  @Get('/async-bad', { response: AsyncUser })
  asyncBad() {
    return { name: 'no id' };
  }

  @Get('/bad', { response: User })
  bad() {
    return { id: 'one', name: 'Ada', passwordHash: 'secret' };
  }

  @Get('/bad-filtered', { response: User })
  @UseFilters(ShowIssues)
  badFiltered() {
    return { id: 'one' };
  }

  @Post('/by-status', { response: { 200: User, 201: Created } })
  byStatus(ctx: Ctx<'/by-status'>) {
    if (ctx.query.created) ctx.status(201);

    return row;
  }

  @Get('/not-found', { response: { 200: User, 404: NotFoundBody } })
  notFound(ctx: Ctx<'/not-found'>) {
    ctx.status(404);

    return { reason: 'gone', secret: 'x' };
  }

  @Get('/unlisted', { response: { 200: User } })
  unlisted(ctx: Ctx<'/unlisted'>) {
    ctx.status(202);

    return row;
  }

  @Get('/thrown', { response: User })
  thrown() {
    throw new NotFoundException('no user');
  }

  @Get('/envelope', { response: z.object({ data: User }) })
  @UseInterceptors(Envelope)
  envelope() {
    return row;
  }

  @Get('/interceptor-status', { response: { 200: User, 201: Created } })
  @UseInterceptors(Status201)
  interceptorStatus() {
    return row;
  }

  @Get('/valibot', { response: v.object({ id: v.number() }) })
  valibot() {
    return row;
  }

  @Get('/loose', { response: z.looseObject({ id: z.number() }) })
  loose() {
    return row;
  }

  @Get('/strict', { response: z.strictObject({ id: z.number() }) })
  strict() {
    return row;
  }
}

@Module({ controllers: [UsersController] })
class AppModule {}

let app: Application;
let server: Server<unknown>;
const logged: unknown[] = [];

beforeAll(async () => {
  app = await Bunavel.create(AppModule);

  app.onUnhandledError = (error) => {
    logged.push(error);
  };

  server = await listenLocal(app);
});

afterAll(async () => {
  await app.close();
});

const get = (path: string, init?: RequestInit) => app.handle(path, init);

describe('route response schemas', () => {
  test("strips the keys a zod object doesn't declare", async () => {
    const res = await get('/user');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 1, name: 'Ada' });
  });

  test('awaits an async handler and an async schema', async () => {
    expect(await (await get('/async')).json()).toEqual({ id: 1 });

    const res = await get('/async-bad');

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ statusCode: 500, message: 'Internal Server Error' });
  });

  test('a failing value is a bare 500, and the issues are logged', async () => {
    logged.length = 0;
    const res = await get('/bad');

    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');

    const error = logged[0] as ResponseValidationError;

    expect(error).toBeInstanceOf(ResponseValidationError);
    expect(error.responseStatus).toBe(200);
    // Not read as the error's own status (filters, resilience's statusOf()).
    expect('status' in error).toBe(false);
    expect(error.issues[0]!.path).toBe('id');
    expect(error.message).toContain('GET /bad (UsersController.bad)');
  });

  test('an exception filter can answer a failure its own way', async () => {
    logged.length = 0;
    const res = await get('/bad-filtered');

    expect(res.status).toBe(502);
    expect(((await res.json()) as { status: number }).status).toBe(200);
    expect(logged).toHaveLength(0);
  });

  test('picks the schema by the status the handler sets', async () => {
    expect(await (await get('/by-status', { method: 'POST' })).json()).toEqual({
      id: 1,
      name: 'Ada',
    });

    const created = await get('/by-status?created=1', { method: 'POST' });

    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ id: 1 });
  });

  test('a non-2xx status uses its own schema, and statuses without one pass as they are', async () => {
    const nf = await get('/not-found');

    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ reason: 'gone' });

    const other = await get('/unlisted');

    expect(other.status).toBe(202);
    expect(await other.json()).toEqual(row);
  });

  test('thrown HttpExceptions are answered as usual', async () => {
    const res = await get('/thrown');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ statusCode: 404, message: 'no user' });
  });

  test('runs after interceptors: it sees their envelope and their status', async () => {
    expect(await (await get('/envelope')).json()).toEqual({ data: { id: 1, name: 'Ada' } });

    const res = await get('/interceptor-status');

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 1 });
  });

  test('library object modes: valibot strips, loose keeps, strict fails', async () => {
    expect(await (await get('/valibot')).json()).toEqual({ id: 1 });
    expect(await (await get('/loose')).json()).toEqual(row);
    expect((await get('/strict')).status).toBe(500);
  });

  test('HEAD runs the schema too, so its headers match GET', async () => {
    const getRes = await fetch(`${server.url}user`);
    const headRes = await fetch(`${server.url}user`, { method: 'HEAD' });

    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');
    expect(headRes.headers.get('content-length')).toBe(getRes.headers.get('content-length'));

    const bad = await fetch(`${server.url}bad`, { method: 'HEAD' });

    expect(bad.status).toBe(500);
  });
});
