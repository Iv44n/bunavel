/**
 * A @Timeout and the call it runs in: on the handler itself it aborts the call (unless a
 * @Fallback answers instead); on a service method the handler calls with its context, it
 * fails that method only.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  inject,
  Injectable,
  Module,
  type Application,
  type Class,
  type Ctx,
} from 'bunavel';
import { Database } from 'bun:sqlite';
import * as Drizzle from 'bunavel/drizzle';
import { Fallback, ResilienceModule, Timeout } from 'bunavel/resilience';
import { drizzle } from 'drizzle-orm/bun-sqlite';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(controllers: Class[], providers: Class[] = [], imports: unknown[] = []) {
  @Module({
    imports: [ResilienceModule.forRoot({ logger: false }), ...(imports as Class[])],
    controllers,
    providers,
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

describe('@Timeout on the handler', () => {
  test('with a @Fallback: the fallback answers, and the call is not aborted', async () => {
    let signal: AbortSignal | undefined;
    let call: Ctx<'/'> | undefined;

    @Controller('/fb')
    class WithFallback {
      @Get('/')
      @Fallback((_error: unknown, _ctx: Ctx<'/'>) => 'fallback')
      @Timeout(20)
      async handler(ctx: Ctx<'/'>) {
        call = ctx;
        signal = ctx.signal;
        await Bun.sleep(60);

        return 'late';
      }
    }
    const { app, errors } = await boot([WithFallback]);
    const res = await app.handle('/fb');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('fallback');
    expect(call!.aborted).toBe(false); // the call: the fallback answered it
    expect(signal!.aborted).toBe(true); // the timed-out attempt's own signal
    await Bun.sleep(60);
    expect(errors).toEqual([]);
  });

  test('without one: it answers 504 and aborts ctx.signal', async () => {
    let signal: AbortSignal | undefined;

    @Controller('/plain')
    class Plain {
      @Get('/')
      @Timeout(20)
      async handler(ctx: Ctx<'/'>) {
        signal = ctx.signal;
        await Bun.sleep(60);

        return 'late';
      }
    }
    const { app } = await boot([Plain]);

    expect((await app.handle('/plain')).status).toBe(504);
    expect(signal!.aborted).toBe(true);
    await Bun.sleep(60);
  });
});

describe('@Timeout on a service method handed ctx', () => {
  test('fails that method only: the handler catches it and carries on', async () => {
    @Injectable()
    class Profile {
      @Timeout(20)
      async load(ctx: Ctx<'/'>) {
        await Bun.sleep(60);

        return { name: ctx.req.url };
      }
      @Timeout('5s')
      async defaults() {
        return { name: 'guest' };
      }
    }
    let aborted: boolean | undefined;

    @Controller('/profile')
    class Profiles {
      private readonly profile = inject(Profile);
      @Get('/')
      async handler(ctx: Ctx<'/'>) {
        try {
          return await this.profile.load(ctx);
        } catch {
          aborted = ctx.signal.aborted;

          return await this.profile.defaults(); // a checkpoint: refused once the call aborted
        }
      }
    }
    const { app, errors } = await boot([Profiles], [Profile]);
    const res = await app.handle('/profile');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: 'guest' });
    expect(aborted).toBe(false);
    await Bun.sleep(60);
    expect(errors).toEqual([]);
  });
});

/** A plain user decorator that wraps the method (and calls it synchronously). */
function logged<This, A extends unknown[], R>(target: (this: This, ...a: A) => R) {
  return function (this: This, ...args: A): R {
    return target.apply(this, args);
  };
}

/** A user decorator that awaits before calling the method. */
function awaitsFirst<This, A extends unknown[], R>(target: (this: This, ...a: A) => Promise<R>) {
  return async function (this: This, ...args: A): Promise<R> {
    await Bun.sleep(1);

    return target.apply(this, args);
  };
}

describe('@Timeout under another wrapping decorator still knows it is the handler', () => {
  test('under @Transactional() (which calls it after an await) and under a user wrapper', async () => {
    const signals: Record<string, AbortSignal> = {};

    @Controller('/wrapped')
    class Wrapped {
      @Get('/tx')
      @Drizzle.Transactional()
      @Timeout(20)
      async tx(ctx: Ctx<'/tx'>) {
        signals.tx = ctx.signal;
        await Bun.sleep(60);

        return 'late';
      }
      @Get('/later')
      @awaitsFirst
      @Timeout(20)
      async later(ctx: Ctx<'/later'>) {
        signals.later = ctx.signal;
        await Bun.sleep(60);

        return 'late';
      }
      @Get('/user')
      @logged
      @Timeout(20)
      async user(ctx: Ctx<'/user'>) {
        signals.user = ctx.signal;
        await Bun.sleep(60);

        return 'late';
      }
    }
    const client = new Database(':memory:');
    const { app, errors } = await boot(
      [Wrapped],
      [],
      [Drizzle.DrizzleModule.forRoot({ drizzle, client })],
    );

    expect((await app.handle('/wrapped/tx')).status).toBe(504);
    expect((await app.handle('/wrapped/user')).status).toBe(504);
    expect(signals.tx!.aborted).toBe(true);
    expect(signals.user!.aborted).toBe(true);
    expect((await app.handle('/wrapped/later')).status).toBe(504);
    expect(signals.later!.aborted).toBe(true);
    await Bun.sleep(60);
    expect(errors).toEqual([]);
  });
});
