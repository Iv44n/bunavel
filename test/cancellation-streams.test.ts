/**
 * A next({ signal }) covers that next() only: once it resolved with a stream (an @Sse()
 * source, a streamed Response body), its signal no longer reaches the stream, so a deadline
 * interceptor doesn't cut it mid-way.
 */
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Sse,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Ctx,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(controllers: Class[]) {
  @Module({ controllers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);

  return app;
}

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(30) });
  }
}

const TICKS = 6;

test('an @Sse() stream outlives the deadline of the next() that started it', async () => {
  @Controller('/sse')
  @UseInterceptors(Deadline)
  class Ticks {
    @Sse('/ticks')
    ticks(ctx: Ctx<'/ticks'>) {
      const signal = ctx.signal; // read in the handler: the signal of the next() that ran it

      return (async function* () {
        for (let i = 1; i <= TICKS && !signal.aborted; i++) {
          yield `tick ${i}`;
          await Bun.sleep(15);
        }
      })();
    }
  }
  const app = await boot([Ticks]);
  const res = await app.handle('/sse/ticks');

  expect(res.status).toBe(200);
  const text = await res.text();

  expect(text.match(/data: tick \d/g)).toHaveLength(TICKS);
});

test('a streamed Response body outlives it too', async () => {
  @Controller('/body')
  @UseInterceptors(Deadline)
  class Body {
    @Get('/')
    handler(ctx: Ctx<'/'>) {
      let i = 0;
      const stream = new ReadableStream<string>({
        async pull(controller) {
          if (++i > TICKS || ctx.signal.aborted) return controller.close();

          await Bun.sleep(15);
          controller.enqueue(`tick ${i}\n`);
        },
      });

      return new Response(stream);
    }
  }
  const app = await boot([Body]);
  const res = await app.handle('/body');

  expect(res.status).toBe(200);
  expect((await res.text()).trim().split('\n')).toHaveLength(TICKS);
});
