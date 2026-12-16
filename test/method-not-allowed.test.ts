// A path routes answer with other methods gets 405 and Allow; a plain OPTIONS there gets 204
// and Allow. Unmatched requests (404 and 405) go through the global exception filters.
import { afterAll, describe, expect, test } from 'bun:test';
import {
  BadRequestException,
  Bunavel,
  Catch,
  Controller,
  Delete,
  Get,
  HttpException,
  Injectable,
  Module,
  Post,
  Put,
  REQUEST,
  Scope,
  Version,
  inject,
  type Application,
  type Context,
  type ExceptionFilter,
  type MiddlewareFunction,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

@Controller('/users')
class Users {
  @Get('/')
  list() {
    return [];
  }
  @Post('/')
  create() {
    return 'created';
  }
  @Get('/me')
  me() {
    return 'me';
  }
  @Delete('/:id')
  remove() {
    return null;
  }
  @Put('/:id/avatar')
  avatar() {
    return 'ok';
  }
}

@Module({ controllers: [Users] })
class AppModule {}

const apps: Application[] = [];

async function make(setup?: (a: Application) => void): Promise<Application> {
  const a = await Bunavel.create(AppModule);

  setup?.(a);
  apps.push(a);

  return a;
}

afterAll(async () => {
  for (const a of apps) await a.close();
});

/** JSON for API clients, HTML text otherwise, with the exception's headers. */
@Catch(HttpException)
class TextFilter implements ExceptionFilter {
  catch(error: HttpException, ctx: Context): Response {
    return new Response(`${error.status} ${error.message} on ${ctx.route.handler}`, {
      status: error.status,
      headers: error.headers,
    });
  }
}

describe('405 Method Not Allowed', () => {
  test('a known path with another method: 405, Allow lists the methods, HEAD with GET', async () => {
    const a = await make();
    const res = await a.handle('/users', { method: 'DELETE' });

    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD, POST, OPTIONS');
    expect(await res.text()).toBe('{"statusCode":405,"message":"Method Not Allowed"}');
  });

  test('methods of every route matching the path count (a literal and a :param)', async () => {
    const a = await make();
    const res = await a.handle('/users/me', { method: 'PATCH' });

    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD, DELETE, OPTIONS');
    const param = await a.handle('/users/7', { method: 'GET' });

    expect(param.status).toBe(405);
    expect(param.headers.get('allow')).toBe('DELETE, OPTIONS');
    const nested = await a.handle('/users/7/avatar', { method: 'POST' });

    expect(nested.headers.get('allow')).toBe('PUT, OPTIONS');
  });

  test('a path no route matches keeps the byte-identical JSON 404', async () => {
    const a = await make();
    const res = await a.handle('/nope', { method: 'POST' });

    expect(res.status).toBe(404);
    expect(res.headers.get('allow')).toBeNull();
    expect(res.headers.get('content-type')).toBe('application/json;charset=utf-8');
    expect(await res.text()).toBe('{"statusCode":404,"message":"Not Found"}');
    // A trailing slash is another path, as Bun routes it.
    expect((await a.handle('/users/me/', { method: 'PATCH' })).status).toBe(404);
  });

  test('a plain OPTIONS on a known path: 204 with Allow; on an unknown one: 404', async () => {
    const a = await make();
    const res = await a.handle('/users', { method: 'OPTIONS' });

    expect(res.status).toBe(204);
    expect(res.headers.get('allow')).toBe('GET, HEAD, POST, OPTIONS');
    expect(await res.text()).toBe('');
    expect((await a.handle('/nope', { method: 'OPTIONS' })).status).toBe(404);
  });

  test('a HEAD where only POST exists is a 405; the served table agrees', async () => {
    const a = await make();
    const server = await listenLocal(a);
    const head = await fetch(new URL('/users/7/avatar', server.url), { method: 'HEAD' });

    expect(head.status).toBe(405);
    expect(head.headers.get('allow')).toBe('PUT, OPTIONS');
    const put = await fetch(new URL('/users', server.url), { method: 'PUT' });

    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toBe('GET, HEAD, POST, OPTIONS');
    const missing = await fetch(new URL('/missing', server.url));

    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('{"statusCode":404,"message":"Not Found"}');
  });

  test('a version a route lacks stays a 404', async () => {
    @Controller('/things')
    class Things {
      @Version('2')
      @Get('/')
      list() {
        return 'v2';
      }
    }
    @Module({ controllers: [Things] })
    class Versioned {}
    const a = await Bunavel.create(Versioned);

    apps.push(a);
    a.enableVersioning({ type: 'header', header: 'x-version' });
    const res = await a.handle('/things', { headers: { 'x-version': '1' } });

    expect(res.status).toBe(404);
    expect((await a.handle('/things', { method: 'POST' })).status).toBe(405);
  });
});

describe('unmatched requests go through the global filters', () => {
  test('a global filter replaces the 404 and the 405 (with its Allow header)', async () => {
    const a = await make((app) => app.useGlobalFilters(new TextFilter()));
    const missing = await a.handle('/nope');

    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('404 Not Found on notFound');
    const wrong = await a.handle('/users', { method: 'PUT' });

    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toBe('GET, HEAD, POST, OPTIONS');
    expect(await wrong.text()).toBe('405 Method Not Allowed on notFound');
  });

  test('with middleware on the 404: the filter still answers, inside the middleware', async () => {
    const tag: MiddlewareFunction = (_ctx, next) => {
      const res = next() as Response;

      res.headers.set('x-tag', '1');

      return res;
    };

    const a = await make((app) => app.use(tag).useGlobalFilters(new TextFilter()));
    const res = await a.handle('/nope');

    expect(await res.text()).toBe('404 Not Found on notFound');
    expect(res.headers.get('x-tag')).toBe('1');
  });

  test('a filter for other errors leaves the default 404 as it was', async () => {
    @Catch(BadRequestException)
    class OnlyBadRequests implements ExceptionFilter {
      catch(): Response {
        return new Response('bad', { status: 400 });
      }
    }
    const a = await make((app) => app.useGlobalFilters(new OnlyBadRequests()));
    const res = await a.handle('/nope');

    expect(res.status).toBe(404);
    expect(await res.text()).toBe('{"statusCode":404,"message":"Not Found"}');
  });

  test('a request-scoped global filter answers the 404 and the 405 in a request scope', async () => {
    @Injectable({ scope: Scope.REQUEST })
    @Catch(HttpException)
    class PerRequest implements ExceptionFilter {
      readonly req = inject(REQUEST);
      catch(error: HttpException, ctx: Context): Response {
        const same = this.req === ctx;

        return new Response(`${error.status} scoped ${same}`, {
          status: error.status,
          headers: error.headers,
        });
      }
    }
    const a = await make((app) => app.useGlobalFilters(PerRequest));
    const missing = await a.handle('/nope');

    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('404 scoped true');
    const wrong = await a.handle('/users', { method: 'PUT' });

    expect(wrong.status).toBe(405);
    expect(wrong.headers.get('allow')).toBe('GET, HEAD, POST, OPTIONS');
    expect(await wrong.text()).toBe('405 scoped true');
  });
});

describe('the OPTIONS answer', () => {
  test('carries headers middleware set with ctx.header(), as the 404 and 405 do', async () => {
    const tag: MiddlewareFunction = (ctx, next) => {
      ctx.header('x-trace', 'abc');

      return next();
    };

    const a = await make((app) => app.use(tag));
    const options = await a.handle('/users', { method: 'OPTIONS' });

    expect(options.status).toBe(204);
    expect(options.headers.get('allow')).toBe('GET, HEAD, POST, OPTIONS');
    expect(options.headers.get('x-trace')).toBe('abc');
    expect((await a.handle('/users', { method: 'PUT' })).headers.get('x-trace')).toBe('abc');
    expect((await a.handle('/nope')).headers.get('x-trace')).toBe('abc');
  });
});
