// Non-native thenables where other packages call user code: a circuit breaker store's
// methods and an UnhandledExceptionBus subscriber. Each is resolved once, never read as a value.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import { CqrsModule, UnhandledExceptionBus } from 'bunavel/cqrs';
import {
  CircuitOpenError,
  MemoryCircuitBreakerStore,
  ResilienceService,
  type CircuitBreakerStore,
} from 'bunavel/resilience';
import { lazy } from './fixtures/thenable';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

/** The memory store, answering every call with a lazy thenable; `made` lists them. */
function lazyStore() {
  const inner = new MemoryCircuitBreakerStore();
  const made: Array<{ calls: number }> = [];

  const wrap = <T>(work: () => T): T => {
    const t = lazy(work);

    made.push(t);

    return t as unknown as T;
  };

  const store: CircuitBreakerStore = {
    acquire: (...a) => wrap(() => inner.acquire(...a)),
    record: (...a) => wrap(() => inner.record(...a)),
    stats: (...a) => wrap(() => inner.stats(...a)),
    force: (...a) => wrap(() => inner.force(...a)),
  };

  return { store, made };
}

describe('a circuit breaker store returning thenables', () => {
  test('admissions and outcomes are awaited: calls pass, then failures open the circuit', async () => {
    const { store, made } = lazyStore();
    const svc = new ResilienceService({ logger: false, store });
    const policy = svc.create(
      {
        circuitBreaker: {
          failureRateThreshold: 50,
          minimumCalls: 2,
          slidingWindow: { type: 'count', size: 2 },
          openDuration: 60_000,
        },
      },
      'lazy',
    );

    expect(await policy.execute(() => 'ok')).toBe('ok');
    await expect(
      policy.execute(() => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(policy.execute(() => 'never')).rejects.toBeInstanceOf(CircuitOpenError);
    // Each thenable was resolved exactly once.
    expect(made.length).toBeGreaterThan(0);
    expect(made.every((t) => t.calls === 1)).toBe(true);
  });
});

describe('an UnhandledExceptionBus subscriber returning a thenable', () => {
  test('its rejection is reported as a failed subscriber, not left unhandled', async () => {
    @Module({ imports: [CqrsModule.forRoot()] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    await app.init();
    const bus = app.get(UnhandledExceptionBus);
    const logged: string[] = [];

    bus.logger = { error: (message: string) => void logged.push(message) };
    bus.subscribe(() =>
      lazy(() => {
        throw new Error('subscriber failed');
      }),
    );
    bus.publish({ exception: new Error('x'), cause: undefined, source: 'saga', handler: 'S.run' });

    for (let i = 0; i < 50 && logged.length === 0; i++) await Bun.sleep(2);

    expect(logged).toEqual(['an UnhandledExceptionBus subscriber threw']);
  });
});
