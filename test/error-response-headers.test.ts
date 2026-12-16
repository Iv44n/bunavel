// Headers set with ctx.header() before an error apply to the default error response, as they do
// to a filter's; the error response's own headers win.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  HttpException,
  Module,
  NotFoundException,
  UnauthorizedException,
  UseGuards,
  type Application,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';

class BearerGuard implements CanActivate {
  canActivate(ctx: Context): boolean {
    ctx.header('www-authenticate', 'Bearer realm="api"');

    throw new UnauthorizedException();
  }
}

/** Headers a runtime may lock (fetch() responses, `Response.redirect()` per the spec). */
function locked(from: Headers): Headers {
  const refuse = () => {
    throw new TypeError('immutable');
  };

  return Object.assign(new Headers(from), { append: refuse, set: refuse, delete: refuse });
}

/** An exception answered with a redirect whose headers can't change. */
class LoginRedirect extends HttpException {
  constructor() {
    super(302, 'Found');
  }

  override toResponse(): Response {
    const res = Response.redirect('https://example.com/login', 302);

    Object.defineProperty(res, 'headers', { value: locked(res.headers) });

    return res;
  }
}

@Controller()
class C {
  @Get('/login-first')
  loginFirst(ctx: Ctx<'/login-first'>) {
    ctx.header('x-trace', 'abc').header('set-cookie', 'next=/account');

    throw new LoginRedirect();
  }

  @Get('/missing')
  missing(ctx: Ctx<'/missing'>) {
    ctx.header('ratelimit-remaining', '9').header('content-type', 'text/csv');
    ctx.header('set-cookie', 'seen=1');

    throw new NotFoundException('No such cat', { headers: { 'cache-control': 'no-store' } });
  }

  /** Headers meant for the file it would have sent: none of them fit the 404. */
  @Get('/download')
  download(ctx: Ctx<'/download'>) {
    ctx
      .header('cache-control', 'public, max-age=3600')
      .header('expires', 'Thu, 01 Jan 2099 00:00:00 GMT')
      .header('etag', '"v1"')
      .header('last-modified', 'Wed, 01 Jan 2025 00:00:00 GMT')
      .header('content-disposition', 'attachment; filename="report.csv"')
      .header('content-encoding', 'gzip')
      .header('content-range', 'bytes 0-9/10')
      .header('x-request-id', 'req-1');

    throw new NotFoundException();
  }

  @Get('/broken')
  broken(ctx: Ctx<'/broken'>) {
    ctx.header('x-trace', 'abc');

    throw new Error('bug');
  }

  @Get('/guarded')
  @UseGuards(BearerGuard)
  guarded() {
    return 'never';
  }
}

@Module({ controllers: [C] })
class M {}

let app: Application;

beforeAll(async () => {
  app = await Bunavel.create(M);

  app.onUnhandledError = () => {};
});

afterAll(async () => {
  await app.close();
});

test("an HttpException's response carries ctx headers; its own and content-type win", async () => {
  const res = await app.handle('/missing');

  expect(res.status).toBe(404);
  expect(res.headers.get('ratelimit-remaining')).toBe('9');
  expect(res.headers.get('set-cookie')).toBe('seen=1');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('content-type')).toStartWith('application/json');
  expect(await res.json()).toEqual({ statusCode: 404, message: 'No such cat' });
});

test("a guard's header reaches the 401 it throws", async () => {
  const res = await app.handle('/guarded');

  expect(res.status).toBe(401);
  expect(res.headers.get('www-authenticate')).toBe('Bearer realm="api"');
});

test('an unhandled error answers 500 with ctx headers', async () => {
  const res = await app.handle('/broken');

  expect(res.status).toBe(500);
  expect(res.headers.get('x-trace')).toBe('abc');
});

test("headers of the body the handler meant to send don't reach the error response", async () => {
  const res = await app.handle('/download');

  expect(res.status).toBe(404);
  expect(res.headers.get('x-request-id')).toBe('req-1');

  for (const name of [
    'cache-control',
    'expires',
    'etag',
    'last-modified',
    'content-disposition',
    'content-encoding',
    'content-range',
  ])
    expect(res.headers.get(name)).toBeNull();

  expect(res.headers.get('content-type')).toStartWith('application/json');
  expect(await res.json()).toEqual({ statusCode: 404, message: 'Not Found' });
});

test('ctx headers on an error response with immutable headers go on a copy', async () => {
  const res = await app.handle('/login-first');

  expect(res.status).toBe(302);
  expect(res.headers.get('location')).toBe('https://example.com/login');
  expect(res.headers.get('x-trace')).toBe('abc');
  expect(res.headers.get('set-cookie')).toBe('next=/account');
});
