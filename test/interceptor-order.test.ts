import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Controller,
  ForbiddenException,
  Get,
  Module,
  Post,
  UseFilters,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type Class,
  type Context,
  type ExceptionFilter,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import { z } from 'zod';

/*
 * A chain ported from the reference framework's request lifecycle: guards, then interceptors
 * (the first registered is the outermost: global, controller, method), then pipes and the
 * handler; on the way out interceptors run inner to outer, and exception filters run after
 * them all (method, then controller, then global). The expected traces below are what that
 * lifecycle produces for the same chain.
 */

const trace: string[] = [];

class Tag implements Interceptor {
  constructor(private readonly name: string) {}
  async intercept(_ctx: Context, next: InterceptorNext) {
    trace.push(`${this.name} before`);

    try {
      const value = await next();

      trace.push(`${this.name} after`);

      return value;
    } catch (error) {
      trace.push(`${this.name} saw ${(error as Error).message}`);
      throw error;
    }
  }
}

/** Throws on the way in when the request asks it to (x-fail: <name>). */
class FailIn implements Interceptor {
  constructor(private readonly name: string) {}
  intercept(ctx: Context, next: InterceptorNext) {
    if (ctx.headers.get('x-fail') === this.name) throw new Error(`${this.name} refused`);

    return next();
  }
}

class Gate implements CanActivate {
  canActivate(ctx: Context) {
    trace.push('guard');

    if (ctx.headers.get('x-deny')) throw new ForbiddenException('denied');

    return true;
  }
}

const filterOf = (name: string, types: Array<Class<Error>> = []) => {
  @Catch(...types)
  class F implements ExceptionFilter {
    catch(error: Error, ctx: Context) {
      trace.push(`${name} filter caught ${error.message}`);
      ctx.status(418);

      return { by: name };
    }
  }

  return F;
};

class NotMine extends Error {}
const MethodFilter = filterOf('method', [NotMine]);
const ControllerFilter = filterOf('controller');
const GlobalFilter = filterOf('global');

@Controller('/order')
@UseGuards(Gate)
@UseInterceptors(new Tag('controller'), new FailIn('controller'))
@UseFilters(ControllerFilter)
class OrderController {
  @Get('/')
  @UseInterceptors(new Tag('method'))
  @UseFilters(MethodFilter)
  ok() {
    trace.push('handler');

    return 'ok';
  }

  @Get('/boom')
  @UseInterceptors(new Tag('method'))
  @UseFilters(MethodFilter)
  boom(): never {
    trace.push('handler');
    throw new Error('boom');
  }

  @Post('/body', { body: z.object({ n: z.number() }) })
  @UseInterceptors(new Tag('method'))
  body() {
    trace.push('handler');

    return 'ok';
  }
}

@Module({ controllers: [OrderController] })
class AppModule {}

async function run(path: string, init?: RequestInit) {
  const app = await Bunavel.create(AppModule);

  app.useGlobalInterceptors(new Tag('global'));
  app.useGlobalFilters(new GlobalFilter());
  trace.length = 0;
  const res = await app.handle(path, init);

  await app.close();

  return { status: res.status, trace: [...trace] };
}

describe('interceptor chain order', () => {
  test('first registered is outermost: global, controller, method; out in reverse', async () => {
    expect(await run('/order')).toEqual({
      status: 200,
      trace: [
        'guard',
        'global before',
        'controller before',
        'method before',
        'handler',
        'method after',
        'controller after',
        'global after',
      ],
    });
  });

  test('a handler error is seen inner to outer, then by the first matching filter', async () => {
    expect(await run('/order/boom')).toEqual({
      status: 418,
      trace: [
        'guard',
        'global before',
        'controller before',
        'method before',
        'handler',
        'method saw boom',
        'controller saw boom',
        'global saw boom',
        // The method filter catches NotMine only: the controller's catch-all takes it.
        'controller filter caught boom',
      ],
    });
  });

  test("an interceptor's own error is seen only by the interceptors outside it", async () => {
    expect(await run('/order', { headers: { 'x-fail': 'controller' } })).toEqual({
      status: 418,
      trace: [
        'guard',
        'global before',
        'controller before',
        'controller saw controller refused',
        'global saw controller refused',
        'controller filter caught controller refused',
      ],
    });
  });

  test('guard errors skip the interceptors; pipe errors pass through them', async () => {
    expect(await run('/order', { headers: { 'x-deny': '1' } })).toEqual({
      status: 418,
      trace: ['guard', 'controller filter caught denied'],
    });
    const bad = await run('/order/body', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ n: 'nope' }),
    });

    expect(bad.status).toBe(418);
    expect(bad.trace.slice(0, 4)).toEqual([
      'guard',
      'global before',
      'controller before',
      'method before',
    ]);
    expect(bad.trace).not.toContain('handler');
    expect(bad.trace.at(-1)).toMatch(/^controller filter caught/);
    expect(bad.trace[4]).toMatch(/^method saw /);
    expect(bad.trace[6]).toMatch(/^global saw /);
  });
});
