import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  callSignal,
  CancelOnDisconnect,
  Controller,
  GatewayTimeoutException,
  Get,
  Injectable,
  inject,
  Module,
  runOutsideCall,
  UseGuards,
  UseInterceptors,
  type Application,
  type CanActivate,
  type Class,
  type Context,
  type Ctx,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import { ResilienceModule, Timeout, TimeoutError } from 'bunavel/resilience';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(controllers: Class[], providers: Class[] = []) {
  @Module({ imports: [ResilienceModule.forRoot({ logger: false })], controllers, providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

/** Bounds what next() starts: the timeout interceptor these tests use. */
class Deadline implements Interceptor {
  constructor(private readonly ms: number) {}
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(this.ms) });
  }
}

/** The same, answering its own 504 instead of the default. */
class MappedDeadline implements Interceptor {
  async intercept(_ctx: Context, next: InterceptorNext) {
    const signal = AbortSignal.timeout(20);

    try {
      return await next({ signal });
    } catch (error) {
      if (error === signal.reason) throw new GatewayTimeoutException('Took too long');

      throw error;
    }
  }
}

/** A store whose writes go through a framework boundary (a resilient method). */
@Injectable()
class Store {
  readonly written: string[] = [];
  @Timeout('5s')
  async write(value: string, ms = 0) {
    if (ms) await Bun.sleep(ms);

    this.written.push(value);
  }
}

describe('next({ signal })', () => {
  test('a timeout interceptor rejects next() at once and aborts the handler signal', async () => {
    let seen: AbortSignal | undefined;
    let finished = false;

    @Controller('/t')
    class T {
      @Get('/slow')
      @UseInterceptors(new Deadline(20))
      async slow(ctx: Ctx<'/slow'>) {
        seen = ctx.signal;
        await Bun.sleep(150);
        finished = true;

        return 'late';
      }
    }
    const { app, errors } = await boot([T]);
    const started = performance.now();
    const res = await app.handle('/t/slow');

    expect(performance.now() - started).toBeLessThan(120);
    expect(res.status).toBe(503);
    expect(seen!.aborted).toBe(true);
    expect((seen!.reason as DOMException).name).toBe('TimeoutError');
    await Bun.sleep(160);
    expect(finished).toBe(true); // cooperative: it ran on, its value dropped
    expect(errors).toEqual([]);
  });

  test('an interceptor can answer its own error for the abort', async () => {
    @Controller('/m')
    class M {
      @Get('/')
      @UseInterceptors(MappedDeadline)
      async slow() {
        await Bun.sleep(100);

        return 'late';
      }
    }
    const { app } = await boot([M]);
    const res = await app.handle('/m');

    expect(res.status).toBe(504);
    expect(((await res.json()) as { message: string }).message).toBe('Took too long');
  });

  test('a signal that never aborts changes nothing', async () => {
    @Controller('/ok')
    class Ok {
      @Get('/')
      @UseInterceptors(new Deadline(1_000))
      async ok() {
        await Bun.sleep(5);

        return { ok: true };
      }
    }
    const { app } = await boot([Ok]);

    expect(await (await app.handle('/ok')).json()).toEqual({ ok: true });
  });
});

describe('checkpoints', () => {
  test('after an abort the handler never performs its next write; one in flight completes', async () => {
    @Controller('/w')
    class W {
      private readonly store = inject(Store);
      @Get('/')
      @UseInterceptors(new Deadline(20))
      async twoWrites() {
        await this.store.write('a', 40); // in flight when the abort lands: completes
        await this.store.write('b'); // a framework boundary after the abort: never runs

        return 'done';
      }
    }
    const { app, errors } = await boot([W], [Store]);

    expect((await app.handle('/w')).status).toBe(503);
    await Bun.sleep(80);
    expect(app.get(Store).written).toEqual(['a']);
    expect(errors).toEqual([]);
  });

  /** A client that leaves while the first of two guards runs: what ran after it. */
  const leaving = async (watch: boolean) => {
    const ran: string[] = [];

    class SlowGuard implements CanActivate {
      async canActivate() {
        ran.push('slow guard');
        await Bun.sleep(40);

        return true;
      }
    }
    class NextGuard implements CanActivate {
      canActivate() {
        ran.push('next guard');

        return true;
      }
    }
    @Controller('/g')
    @UseGuards(SlowGuard, NextGuard)
    @CancelOnDisconnect(watch)
    class G {
      @Get('/')
      handler() {
        ran.push('handler');

        return 'x';
      }
    }
    const { app, errors } = await boot([G]);
    const client = new AbortController();

    setTimeout(() => client.abort(), 10);
    const res = await app.handle('/g', { signal: client.signal }).catch(() => undefined);

    expect(errors).toEqual([]);

    return { status: res?.status, ran };
  };

  test('under @CancelOnDisconnect() a client that leaves stops the guards and the handler', async () => {
    const { status, ran } = await leaving(true);

    expect(status).toBe(499);
    expect(ran).toEqual(['slow guard']);
  });

  test("by default checkpoints don't read the client's signal (Bun builds it on first read)", async () => {
    const { ran } = await leaving(false);

    expect(ran).toEqual(['slow guard', 'next guard', 'handler']);
  });

  test('services reach the call signal through callSignal(); runOutsideCall() leaves it', async () => {
    @Injectable()
    class Probe {
      inside() {
        return callSignal();
      }
      outside() {
        return runOutsideCall(() => callSignal());
      }
    }
    let same = false;
    let outside: AbortSignal | undefined;

    @Controller('/s')
    class S {
      private readonly probe = inject(Probe);
      @Get('/')
      async handler(ctx: Ctx<'/'>) {
        await Bun.sleep(1);
        same = this.probe.inside() === ctx.signal;
        outside = this.probe.outside();

        return 'ok';
      }
    }
    const { app } = await boot([S], [Probe]);

    await app.handle('/s');
    expect(same).toBe(true);
    expect(outside).toBeUndefined();
    expect(callSignal()).toBeUndefined();
  });

  test('a @Timeout on the handler that gives up aborts ctx.signal', async () => {
    let seen: AbortSignal | undefined;

    @Controller('/to')
    class To {
      private readonly store = inject(Store);
      @Get('/')
      @Timeout(20)
      async slow(ctx: Ctx<'/'>) {
        seen = ctx.signal;
        await Bun.sleep(50);
        await this.store.write('after');
      }
    }
    const { app } = await boot([To], [Store]);
    const res = await app.handle('/to');

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(seen!.reason).toBeInstanceOf(TimeoutError);
    await Bun.sleep(60);
    expect(app.get(Store).written).toEqual([]);
  });
});
