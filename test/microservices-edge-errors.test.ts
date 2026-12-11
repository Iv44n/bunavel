// What a handler, guard or filter throws, however odd, reaches the caller in the wire's error
// shape (an RpcException's error as it is, anything else as Internal server error), the
// same over every transport, and never costs the caller its reply or the server its drain.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Catch, Controller, Module, UseFilters, UseGuards, type ExceptionFilter } from 'bunavel';
import { MessagePattern, RpcException, type RpcContext } from 'bunavel/microservices';
import { z } from 'zod';
import {
  closeEdge,
  collect,
  outcome,
  p,
  startOver,
  TRANSPORTS,
} from './fixtures/microservices-edge';

afterEach(closeEdge);

const INTERNAL = { rpc: { status: 'error', message: 'Internal server error' } };

class Odd extends Error {}

@Catch(Odd)
class ThrowingFilter implements ExceptionFilter<Odd, RpcContext> {
  catch(): never {
    throw new Error('the filter itself broke');
  }
}
@Catch(Odd)
class RethrowRpcFilter implements ExceptionFilter<Odd, RpcContext> {
  catch(): never {
    throw new RpcException({ code: 'FROM_FILTER' });
  }
}
@Catch(Odd)
class RejectingFilter implements ExceptionFilter<Odd, RpcContext> {
  async catch(): Promise<never> {
    await Bun.sleep(1);
    throw new RpcException('rejected later');
  }
}
@Catch()
class CatchAll implements ExceptionFilter<unknown, RpcContext> {
  catch(error: unknown): never {
    throw error;
  }
}

const cyclicError = () => {
  const e = new Error('cyclic') as Error & { self?: unknown };

  e.self = e;

  return e;
};

const cyclicObject = () => {
  const o: Record<string, unknown> = { code: 'CYCLE' };

  o.self = o;

  return o;
};

const big = 'x'.repeat(1024 * 1024);

@Controller()
class Throwers {
  @MessagePattern(p('null')) null_() {
    throw null;
  }
  @MessagePattern(p('undefined')) undefined_() {
    throw undefined;
  }
  @MessagePattern(p('number')) number_() {
    throw 42;
  }
  @MessagePattern(p('symbol')) symbol_() {
    throw Symbol('s');
  }
  @MessagePattern(p('frozen')) frozen() {
    throw Object.freeze({ frozen: true });
  }
  @MessagePattern(p('getter')) getter() {
    throw {
      get message(): string {
        throw new Error('getter');
      },
    };
  }
  @MessagePattern(p('cyclic')) cyclic() {
    throw cyclicError();
  }
  @MessagePattern(p('rpc-huge')) rpcHuge() {
    throw new RpcException({ big });
  }
  @MessagePattern(p('rpc-cyclic')) rpcCyclic() {
    throw new RpcException(cyclicObject());
  }
  @MessagePattern(p('rpc-getter')) rpcGetter() {
    throw new RpcException({
      code: 1,
      get detail(): string {
        throw new Error('detail getter');
      },
    });
  }
  @MessagePattern(p('filter-throws')) @UseFilters(ThrowingFilter) filterThrows() {
    throw new Odd();
  }
  @MessagePattern(p('filter-rethrows-rpc')) @UseFilters(RethrowRpcFilter) filterRethrows() {
    throw new Odd();
  }
  @MessagePattern(p('filter-rejects')) @UseFilters(RejectingFilter) filterRejects() {
    throw new Odd();
  }
  @MessagePattern(p('filter-throws-midstream'))
  @UseFilters(ThrowingFilter)
  async *filterMidStream() {
    yield 1;
    throw new Odd();
  }
  @MessagePattern(p('guard-rejects-rpc'))
  @UseGuards({
    canActivate: async (_ctx: RpcContext): Promise<boolean> => {
      await Bun.sleep(1);
      throw new RpcException({ code: 'GUARD' });
    },
  })
  guardedRpc() {
    return 'unreachable';
  }
  @MessagePattern(p('guard-rejects-error'))
  @UseGuards({
    canActivate: async (_ctx: RpcContext): Promise<boolean> => {
      await Bun.sleep(1);
      throw new Error('guard broke');
    },
  })
  guardedError() {
    return 'unreachable';
  }
  @MessagePattern(p('validated-stream'), { schema: z.object({ n: z.number() }) })
  async *validatedStream(data: { n: number }) {
    for (let i = 0; i < data.n; i++) yield i;
  }
  @MessagePattern(p('echo')) echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Throwers] })
class ThrowersModule {}

const expected: Record<string, unknown> = {
  null: INTERNAL,
  undefined: INTERNAL,
  number: INTERNAL,
  symbol: INTERNAL,
  frozen: INTERNAL,
  getter: INTERNAL,
  cyclic: INTERNAL,
  'rpc-huge': { rpc: { big } },
  'rpc-cyclic': INTERNAL,
  'rpc-getter': INTERNAL,
  'filter-throws': INTERNAL,
  'filter-rethrows-rpc': { rpc: { code: 'FROM_FILTER' } },
  'filter-rejects': { rpc: { status: 'error', message: 'rejected later' } },
  'guard-rejects-rpc': { rpc: { code: 'GUARD' } },
  'guard-rejects-error': INTERNAL,
  'validated-stream': {
    rpc: {
      status: 'error',
      message: 'Validation failed',
      issues: [{ path: 'n', message: 'Invalid input: expected number, received string' }],
    },
  },
};

describe.each(TRANSPORTS)('%s', (transport) => {
  test('odd throws reply in the wire’s error shapes; unknown ones are reported, not leaked', async () => {
    const { client, logs } = await startOver(transport, ThrowersModule);
    const c = client(5000);
    const results: Record<string, unknown> = {};

    for (const name of Object.keys(expected))
      results[name] = await outcome(() =>
        c.send(p(name), name === 'validated-stream' ? { n: 'x' } : null),
      );

    // NATS's default max_payload is 1 MiB: the huge error can't be published, so the server
    // answers Internal server error instead, as for any reply it can't send.
    expect(results).toEqual(
      transport === 'NATS' ? { ...expected, 'rpc-huge': INTERNAL } : expected,
    );
    expect(await collect(c.send(p('filter-throws-midstream'), null))).toEqual([1, INTERNAL]);
    // Each Internal server error reached onUnhandledError (logged by default).
    expect(logs.errors.length).toBeGreaterThanOrEqual(
      Object.values(expected).filter((v) => v === INTERNAL).length,
    );
  });

  test('an onUnhandledError that throws still lets the caller have its reply and the server drain', async () => {
    const { app, client } = await startOver(transport, ThrowersModule, {
      drainTimeout: 60_000,
      setup: (a) => {
        a.onUnhandledError = () => {
          throw new Error('error reporter down');
        };
      },
    });
    const c = client(2000);
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});

    try {
      expect(await outcome(() => c.send(p('cyclic'), null))).toEqual(INTERNAL);
      // What it couldn't report went to the console instead.
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }

    expect(await outcome(() => c.send(p('echo'), 'next'))).toEqual({ ok: 'next' });
    // Nothing is left counted in flight: close() doesn't wait out the 60s drainTimeout.
    const started = Date.now();

    await app.close();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('a thrown object whose `constructor` getter throws, with a catch-all filter', async () => {
    @Controller()
    class Sneaky {
      @MessagePattern(p('sneaky'))
      sneaky() {
        throw {
          get constructor(): never {
            throw new Error('constructor getter');
          },
        };
      }
    }
    @Module({ controllers: [Sneaky] })
    class SneakyModule {}
    const { app, client } = await startOver(transport, SneakyModule, {
      drainTimeout: 60_000,
      setup: (a) => a.useGlobalFilters(new CatchAll()),
    });

    expect(await outcome(() => client(2000).send(p('sneaky'), null))).toEqual(INTERNAL);
    const started = Date.now();

    await app.close();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('a request or event JSON can’t hold rejects with JSON’s TypeError', async () => {
    const { client } = await startOver(transport, ThrowersModule);
    const c = client(2000);
    const cycle: Record<string, unknown> = {};

    cycle.self = cycle;
    const kinds = await Promise.all([
      outcome(() => c.send(p('echo'), 1n)),
      outcome(() => c.send(p('echo'), cycle)),
      outcome(() => c.emit(p('echo'), 1n)),
    ]);

    for (const k of kinds) expect(k).toMatchObject({ error: 'TypeError' });

    // The client still works afterwards.
    expect(await c.send(p('echo'), 'fine')).toBe('fine');
  });
});
