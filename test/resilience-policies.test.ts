import { afterEach, describe, expect, jest, test } from 'bun:test';
import { BadRequestException, HttpException } from 'bunavel';
import {
  BulkheadFullError,
  CircuitOpenError,
  currentAttempt,
  RateLimitedError,
  ResilienceService,
  TimeoutError,
  type ResilienceEvent,
} from 'bunavel/resilience';

const fast = { delay: 1, jitter: 'none' } as const;

function service(options: ConstructorParameters<typeof ResilienceService>[0] = {}) {
  const svc = new ResilienceService({ logger: false, ...options });
  const events: ResilienceEvent[] = [];

  svc.onEvent((e) => events.push(e));

  return { svc, events, types: () => events.map((e) => e.type) };
}

const fail = (message = 'boom') => {
  throw new Error(message);
};

const failing = () => fail();

afterEach(() => {
  jest.useRealTimers();
});

describe('retry', () => {
  test('retries up to attempts (first included), then throws the last error', async () => {
    const { svc, events } = service();
    const policy = svc.create({ retry: { attempts: 3, backoff: fast } });
    const seen: number[] = [];

    await expect(
      policy.execute(({ attempt }) => {
        seen.push(attempt);
        fail(`attempt ${attempt}`);
      }),
    ).rejects.toThrow('attempt 3');
    expect(seen).toEqual([1, 2, 3]);
    expect(events.map((e) => e.type === 'retry' && e.attempt)).toEqual([1, 2]);
  });

  test('stops at the first success', async () => {
    const { svc } = service();
    let n = 0;
    const out = await svc
      .create({ retry: { attempts: 5, backoff: fast } })
      .execute(() => (++n < 3 ? fail() : 'ok'));

    expect(out).toBe('ok');
    expect(n).toBe(3);
  });

  test('exponential backoff with factor and maxDelay, without jitter', async () => {
    const { svc, events } = service();
    const policy = svc.create({
      retry: { attempts: 5, backoff: { delay: 2, factor: 3, maxDelay: 10, jitter: 'none' } },
    });

    await expect(policy.execute(() => fail())).rejects.toThrow();
    expect(events.flatMap((e) => (e.type === 'retry' ? [e.delayMs] : []))).toEqual([2, 6, 10, 10]);
  });

  test('full and equal jitter stay within their ranges; a function decides the wait', async () => {
    const random = Math.random;

    try {
      Math.random = () => 0.5;
      const { svc, events } = service();

      await expect(
        svc
          .create({ retry: { attempts: 2, backoff: { delay: 8, jitter: 'full' } } })
          .execute(failing),
      ).rejects.toThrow();
      await expect(
        svc
          .create({ retry: { attempts: 2, backoff: { delay: 8, jitter: 'equal' } } })
          .execute(failing),
      ).rejects.toThrow();
      await expect(
        svc
          .create({ retry: { attempts: 2, backoff: (attempt, e) => (e ? attempt * 3 : 0) } })
          .execute(failing),
      ).rejects.toThrow();
      expect(events.flatMap((e) => (e.type === 'retry' ? [e.delayMs] : []))).toEqual([4, 6, 3]);
    } finally {
      Math.random = random;
    }
  });

  test('client errors are not retried by default; 408 and 429 are', async () => {
    const { svc } = service();
    const policy = svc.create({ retry: { attempts: 3, backoff: fast } });
    let n = 0;

    await expect(
      policy.execute(() => {
        n++;
        throw new BadRequestException();
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(n).toBe(1);
    n = 0;
    await expect(
      policy.execute(() => {
        n++;
        throw Object.assign(new Error('slow down'), { statusCode: 429 });
      }),
    ).rejects.toThrow('slow down');
    expect(n).toBe(3);
  });

  test('retryIf decides with the error and attempt number', async () => {
    const { svc } = service();
    const calls: number[] = [];

    await expect(
      svc
        .create({
          retry: {
            attempts: 5,
            backoff: fast,
            retryIf: (e, attempt) => (e as Error).message === 'transient' && attempt < 2,
          },
        })
        .execute(({ attempt }) => {
          calls.push(attempt);
          fail('transient');
        }),
    ).rejects.toThrow('transient');
    expect(calls).toEqual([1, 2]);
  });

  test('retryOnResult retries on a value and returns the last one', async () => {
    const { svc } = service();
    let n = 0;
    const policy = svc.create({
      retry: {
        attempts: 3,
        backoff: fast,
        retryOnResult: (r: unknown) => (r as Response).status === 503,
      },
    });
    const res = await policy.execute(() => new Response(null, { status: ++n < 3 ? 503 : 200 }));

    expect(res.status).toBe(200);
    n = -10;
    expect((await policy.execute(() => new Response(null, { status: 503 }))).status).toBe(503);
  });

  test("the caller's abort stops retrying, including during backoff", async () => {
    const { svc } = service();
    const controller = new AbortController();
    let n = 0;
    const p = svc
      .create({ retry: { attempts: 10, backoff: { delay: 50, jitter: 'none' } } })
      .execute(
        () => {
          n++;
          fail();
        },
        { signal: controller.signal },
      );

    await Bun.sleep(10);
    controller.abort(new Error('client left'));
    await expect(p).rejects.toThrow('client left');
    expect(n).toBe(1);
  });

  test('bad settings fail when the policy is created', () => {
    const { svc } = service();

    expect(() => svc.create({ retry: { attempts: 0 } })).toThrow(
      'attempts must be an integer >= 1',
    );
    expect(() => svc.create({ retry: { backoff: { factor: 0.5 } } })).toThrow('factor');
    expect(() => svc.create({ timeout: '1 second' as never })).toThrow('duration');
    expect(() => svc.create({ timeout: 0 })).toThrow('greater than 0');
    expect(() => svc.create({ bogus: 1 } as never)).toThrow("unknown stage 'bogus'");
  });
});

describe('timeout', () => {
  test('aborts the attempt signal with the TimeoutError and rejects', async () => {
    const { svc, events } = service();
    let signal: AbortSignal | undefined;
    const err = await svc
      .create({ timeout: 20 }, 'slow')
      .execute(({ signal: s }) => {
        signal = s;

        return new Promise(() => {});
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(TimeoutError);
    expect((err as TimeoutError).timeoutMs).toBe(20);
    expect((err as TimeoutError).code).toBe('TIMEOUT');
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).toBe(err);
    expect(events).toMatchObject([{ type: 'timeout', policy: 'slow', timeoutMs: 20 }]);
  });

  test('applies per attempt: each retry gets a fresh signal and budget', async () => {
    const { svc } = service();
    const signals: AbortSignal[] = [];
    const out = await svc
      .create({ timeout: 30, retry: { attempts: 3, backoff: fast } })
      .execute(({ signal, attempt }) => {
        signals.push(signal);

        // The first two attempts hang; the third answers within its own budget.
        return attempt < 3 ? new Promise(() => {}) : Bun.sleep(15).then(() => 'third');
      });

    expect(out).toBe('third');
    expect(signals.length).toBe(3);
    expect(new Set(signals).size).toBe(3);
    expect(signals.map((s) => s.aborted)).toEqual([true, true, false]);
  });

  test('a signal first read after the timeout is already aborted', async () => {
    const { svc } = service();
    let late: AbortSignal | undefined;

    await expect(
      svc.create({ timeout: 5 }).execute(async (ctx) => {
        await Bun.sleep(20);
        late = ctx.signal;
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
    await Bun.sleep(30);
    expect(late?.aborted).toBe(true);
    expect(late?.reason).toBeInstanceOf(TimeoutError);
  });

  test("the attempt signal also follows the caller's signal", async () => {
    const { svc } = service();
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const p = svc.create({ timeout: 1000 }).execute(
      ({ signal }) => {
        seen = signal;

        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      },
      { signal: controller.signal },
    );

    controller.abort(new Error('caller'));
    await expect(p).rejects.toThrow('caller');
    expect(seen?.aborted).toBe(true);
  });
});

describe('circuit breaker', () => {
  const breakerOpts = {
    failureRateThreshold: 50,
    minimumCalls: 4,
    slidingWindow: { type: 'count', size: 4 },
    openDuration: 1000,
  } as const;

  test('closed → open → half-open → closed, lazily, with fake timers', async () => {
    jest.useFakeTimers();
    const { svc, types } = service();
    const policy = svc.create({ circuitBreaker: breakerOpts }, 'carrier');
    const breaker = svc.circuitBreaker('carrier');

    // 1 failure in 3 calls: under minimumCalls, still closed.
    await policy.execute(() => 'ok');
    await policy.execute(() => 'ok');
    await expect(policy.execute(() => fail())).rejects.toThrow('boom');
    expect(breaker.state).toBe('closed');
    // 2 of 4 failed: 50% → open.
    await expect(policy.execute(() => fail())).rejects.toThrow('boom');
    expect(breaker.state).toBe('open');
    let ran = false;
    const rejected = await policy
      .execute(() => {
        ran = true;
      })
      .catch((e: unknown) => e);

    expect(ran).toBe(false);
    expect(rejected).toBeInstanceOf(CircuitOpenError);
    expect((rejected as CircuitOpenError).retryAfterMs).toBe(1000);
    expect((await breaker.stats()).retryAfterMs).toBe(1000);

    jest.advanceTimersByTime(400);
    expect(((await policy.execute(failing).catch((e) => e)) as CircuitOpenError).retryAfterMs).toBe(
      600,
    );
    jest.advanceTimersByTime(600);
    // The next call is the probe; it succeeds, so the breaker closes with an empty window.
    expect(await policy.execute(() => 'probe')).toBe('probe');
    expect(breaker.state).toBe('closed');
    expect(await breaker.stats()).toMatchObject({ state: 'closed', calls: 0, failures: 0 });
    expect(types()).toEqual([
      'circuit-open',
      'circuit-rejected',
      'circuit-rejected',
      'circuit-half-open',
      'circuit-closed',
    ]);
  });

  test('a failed probe reopens it for another openDuration', async () => {
    jest.useFakeTimers();
    const { svc } = service();
    const policy = svc.create({ circuitBreaker: breakerOpts }, 'b');

    await svc.circuitBreaker('b').trip();
    jest.advanceTimersByTime(1000);
    await expect(policy.execute(() => fail('probe failed'))).rejects.toThrow('probe failed');
    const err = (await policy.execute(() => 1).catch((e) => e)) as CircuitOpenError;

    expect(err).toBeInstanceOf(CircuitOpenError);
    expect(err.retryAfterMs).toBe(1000);
  });

  test('half-open admits halfOpenMaxCalls probes and needs that many successes', async () => {
    jest.useFakeTimers();
    const { svc } = service();
    const policy = svc.create(
      { circuitBreaker: { ...breakerOpts, halfOpenMaxCalls: 2 } },
      'probes',
    );
    const breaker = svc.circuitBreaker('probes');

    await breaker.trip();
    jest.advanceTimersByTime(1000);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const p1 = policy.execute(() => gate.then(() => 1));
    const p2 = policy.execute(() => gate.then(() => 2));
    // A third concurrent call is refused while two probes run.
    const third = (await policy.execute(() => 3).catch((e) => e)) as CircuitOpenError;

    expect(third).toBeInstanceOf(CircuitOpenError);
    expect(third.state).toBe('half-open');
    release();
    expect(await Promise.all([p1, p2])).toEqual([1, 2]);
    expect(breaker.state).toBe('closed');
  });

  test('a time window forgets old failures', async () => {
    jest.useFakeTimers();
    const { svc } = service();
    const policy = svc.create(
      {
        circuitBreaker: {
          failureRateThreshold: 100,
          minimumCalls: 2,
          slidingWindow: { type: 'time', size: '10s' },
        },
      },
      'timed',
    );

    await expect(policy.execute(failing)).rejects.toThrow();
    jest.advanceTimersByTime(11_000);
    await expect(policy.execute(failing)).rejects.toThrow();
    // The first failure slid out: 1 call in the window, under minimumCalls.
    expect(svc.circuitBreaker('timed').state).toBe('closed');
    await expect(policy.execute(failing)).rejects.toThrow();
    expect(svc.circuitBreaker('timed').state).toBe('open');
  });

  test('client errors, recordIf and other policies are not counted', async () => {
    const { svc } = service();
    const policy = svc.create(
      {
        circuitBreaker: {
          minimumCalls: 1,
          failureRateThreshold: 100,
          recordIf: (e) => !(e instanceof TypeError),
        },
      },
      'rec',
    );

    await expect(policy.execute(() => Promise.reject(new TypeError('ignored')))).rejects.toThrow();
    expect(svc.circuitBreaker('rec').state).toBe('closed');
    const plain = svc.create(
      { circuitBreaker: { minimumCalls: 1, failureRateThreshold: 100 } },
      'plain',
    );

    await expect(
      plain.execute(() => Promise.reject(new HttpException(404, 'nope'))),
    ).rejects.toThrow();
    expect(svc.circuitBreaker('plain').state).toBe('closed');
    await expect(
      plain.execute(() => Promise.reject(new HttpException(503, 'down'))),
    ).rejects.toThrow();
    expect(svc.circuitBreaker('plain').state).toBe('open');
  });

  test('timeouts count as failures', async () => {
    const { svc } = service();
    const policy = svc.create(
      { timeout: 5, circuitBreaker: { minimumCalls: 1, failureRateThreshold: 100 } },
      't',
    );

    await expect(policy.execute(() => new Promise(() => {}))).rejects.toBeInstanceOf(TimeoutError);
    expect(svc.circuitBreaker('t').state).toBe('open');
  });

  test('trip() and reset(); a same-name breaker with other settings is refused', async () => {
    const { svc } = service();
    const b = svc.circuitBreaker('manual', { minimumCalls: 3 });

    expect(svc.circuitBreaker('manual')).toBe(b);
    await b.trip();
    expect(b.state).toBe('open');
    await b.reset();
    expect(b.state).toBe('closed');
    expect(() => svc.circuitBreaker('manual', { minimumCalls: 4 })).toThrow('other settings');
    expect(() => svc.circuitBreaker('nope')).toThrow('Unknown circuit breaker');
    expect(svc.circuitBreakers().map((x) => x.name)).toEqual(['manual']);
  });
});

describe('bulkhead', () => {
  test('runs maxConcurrent, queues maxQueue in order, rejects the rest', async () => {
    const { svc, events } = service();
    const policy = svc.create({ bulkhead: { maxConcurrent: 2, maxQueue: 1 } }, 'pool');
    const order: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));

    const task = (i: number) => async () => {
      order.push(i);
      await gate;

      return i;
    };

    const running = [policy.execute(task(1)), policy.execute(task(2)), policy.execute(task(3))];
    const full = (await policy.execute(task(4)).catch((e) => e)) as BulkheadFullError;

    expect(full).toBeInstanceOf(BulkheadFullError);
    expect(full).toMatchObject({ reason: 'full', active: 2, queued: 1, code: 'BULKHEAD_FULL' });
    await Bun.sleep(0);
    expect(order).toEqual([1, 2]);
    expect(svc.bulkhead('pool').stats()).toMatchObject({ active: 2, queued: 1 });
    release();
    expect(await Promise.all(running)).toEqual([1, 2, 3]);
    expect(order).toEqual([1, 2, 3]);
    expect(svc.bulkhead('pool').stats()).toMatchObject({ active: 0, queued: 0 });
    expect(events).toMatchObject([{ type: 'bulkhead-rejected', reason: 'full', policy: 'pool' }]);
  });

  test('queueTimeout rejects a call that waited too long', async () => {
    const { svc } = service();
    const policy = svc.create({ bulkhead: { maxConcurrent: 1, maxQueue: 5, queueTimeout: 10 } });
    const hold = policy.execute(() => Bun.sleep(60));
    const err = (await policy.execute(() => 'late').catch((e) => e)) as BulkheadFullError;

    expect(err).toMatchObject({ reason: 'queue-timeout' });
    await hold;
  });

  test('a timed-out attempt gives its slot back', async () => {
    const { svc } = service();
    const policy = svc.create({ timeout: 10, bulkhead: { maxConcurrent: 1 } });

    await expect(policy.execute(() => new Promise(() => {}))).rejects.toBeInstanceOf(TimeoutError);
    expect(await policy.execute(() => 'next')).toBe('next');
  });
});

describe('outbound rate limit', () => {
  test('allows limit calls, then waits up to maxWait, then rejects with retryAfterMs', async () => {
    jest.useFakeTimers();
    const { svc, events } = service();
    const policy = svc.create({ outboundRateLimit: { limit: 2, interval: 1000 } }, 'api');

    expect(await policy.execute(() => 1)).toBe(1);
    expect(await policy.execute(() => 2)).toBe(2);
    const err = (await policy.execute(() => 3).catch((e) => e)) as RateLimitedError;

    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err.retryAfterMs).toBe(500);
    expect(events).toMatchObject([{ type: 'rate-limited', policy: 'api', retryAfterMs: 500 }]);
    jest.advanceTimersByTime(500);
    expect(await policy.execute(() => 4)).toBe(4);
  });

  test('with maxWait, a call waits its turn instead', async () => {
    const { svc } = service();
    const policy = svc.create({ outboundRateLimit: { limit: 1, interval: 40, maxWait: 100 } });
    const t0 = performance.now();

    await policy.execute(() => 1);
    await policy.execute(() => 2);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(30);
  });
});

describe('stage order: fallback → retry → breaker → rate limit → bulkhead → timeout', () => {
  test('an open breaker is not retried, and every attempt is recorded', async () => {
    const { svc, types } = service();
    const policy = svc.create(
      {
        retry: { attempts: 5, backoff: fast },
        circuitBreaker: { minimumCalls: 2, failureRateThreshold: 100 },
      },
      'order',
    );
    let n = 0;
    const err = await policy
      .execute(() => {
        n++;
        fail();
      })
      .catch((e) => e);

    // Attempts 1 and 2 fail and open the breaker; attempt 3 is rejected and not retried.
    expect(n).toBe(2);
    expect(err).toBeInstanceOf(CircuitOpenError);
    expect(types()).toEqual(['retry', 'circuit-open', 'retry', 'circuit-rejected']);
  });

  test('backoff holds no bulkhead slot; a full bulkhead is not retried', async () => {
    const { svc } = service();
    const policy = svc.create({
      retry: { attempts: 2, backoff: { delay: 40, jitter: 'none' } },
      bulkhead: { maxConcurrent: 1 },
    });
    let n = 0;
    const retrying = policy.execute(() => (++n === 1 ? fail() : 'second'));

    await Bun.sleep(10); // first attempt failed; now backing off
    expect(await policy.execute(() => 'other')).toBe('other');
    expect(await retrying).toBe('second');
    let release!: () => void;
    const busy = policy.execute(() => new Promise<void>((r) => (release = r)));
    let attempts = 0;

    await expect(
      policy.execute(() => {
        attempts++;
      }),
    ).rejects.toBeInstanceOf(BulkheadFullError);
    expect(attempts).toBe(0);
    release();
    await busy;
  });

  test('fallback is outermost: it answers open breakers, but not client errors or caller aborts', async () => {
    const { svc, types } = service();
    const policy = svc.create({ circuitBreaker: { minimumCalls: 1 } }, 'fb');

    await svc.circuitBreaker('fb').trip();
    expect(
      await policy.execute(() => 'live', { fallback: (e) => `cached (${(e as Error).name})` }),
    ).toBe('cached (CircuitOpenError)');
    await expect(
      svc
        .create({})
        .execute(() => Promise.reject(new BadRequestException()), { fallback: () => 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(
      await svc.create({}).execute(() => Promise.reject(new Error('custom')), {
        fallback: () => 'handled',
        fallbackIf: (e) => (e as Error).message === 'custom',
      }),
    ).toBe('handled');
    expect(types()).toContain('fallback');
  });
});

describe('review fixes', () => {
  test('a count window smaller than minimumCalls is refused (it could never open)', () => {
    const { svc } = service();

    expect(() =>
      svc.create({ circuitBreaker: { slidingWindow: { type: 'count', size: 5 } } }, 'small'),
    ).toThrow('a count window of 5 calls never reaches minimumCalls 10');
    expect(() => svc.create({ circuitBreaker: { minimumCalls: 30 } }, 'default-window')).toThrow(
      'never reaches minimumCalls 30',
    );
    // Time windows have no such cap.
    svc.create({
      circuitBreaker: { minimumCalls: 30, slidingWindow: { type: 'time', size: '1m' } },
    });
    expect(
      () =>
        new ResilienceService({
          defaults: { circuitBreaker: { slidingWindow: { type: 'count', size: 3 } } },
        }),
    ).toThrow('never reaches minimumCalls 10');
  });

  test('a throwing recordIf counts as a failure, so a half-open probe still settles', async () => {
    const { svc } = service();
    let broken = false;
    const policy = svc.create(
      {
        circuitBreaker: {
          minimumCalls: 1,
          slidingWindow: { type: 'count', size: 1 },
          openDuration: 5,
          recordIf: () => {
            if (broken) throw new Error('recordIf bug');

            return true;
          },
        },
      },
      'rif',
    );
    const breaker = svc.circuitBreaker('rif');

    await expect(policy.execute(failing)).rejects.toThrow();
    expect(breaker.state).toBe('open');
    await Bun.sleep(10);
    broken = true;
    await expect(policy.execute(failing)).rejects.toThrow('boom');
    // The probe was recorded (as a failure): open again, not stuck half-open.
    expect(breaker.state).toBe('open');
    broken = false;
    await Bun.sleep(10);
    expect(await policy.execute(() => 'ok')).toBe('ok');
    expect(breaker.state).toBe('closed');
  });

  test('a bulkhead rejection spends no rate-limit token', async () => {
    const { svc } = service();
    const policy = svc.create(
      { outboundRateLimit: { limit: 5, interval: 60_000 }, bulkhead: { maxConcurrent: 1 } },
      'rl-bh',
    );
    let release!: () => void;
    const hold = policy.execute(() => new Promise<void>((r) => (release = r)));
    const rejected = await Promise.allSettled(
      Array.from({ length: 4 }, () => policy.execute(() => 1)),
    );

    expect(rejected.every((r) => r.status === 'rejected')).toBe(true);
    release();
    await hold;
    // Only the call that ran took a token.
    expect(Math.floor(svc.rateLimiter('rl-bh').available())).toBe(4);
  });

  test('a token is refunded when the bulkhead fills while the call waited for it', async () => {
    const { svc } = service();
    const policy = svc.create(
      {
        outboundRateLimit: { limit: 1, interval: 50, maxWait: 100 },
        bulkhead: { maxConcurrent: 1 },
      },
      'refund',
    );

    await policy.execute(() => 1); // uses the only token
    let release!: () => void;
    const waiting = policy.execute(() => 'waited'); // waits ~50 ms for a token
    // Meanwhile another call takes the slot (the bulkhead has room now, the limiter doesn't matter).
    const holder = svc
      .create({ bulkhead: { maxConcurrent: 1 } }, 'refund')
      .execute(() => new Promise<void>((r) => (release = r)));

    await expect(waiting).rejects.toMatchObject({ code: 'BULKHEAD_FULL' });
    release();
    await holder;
    expect(svc.rateLimiter('refund').available()).toBeGreaterThanOrEqual(0.9);
  });
});

describe('presets and attempts', () => {
  test("a preset's breaker and bulkhead are shared under its name", async () => {
    const { svc } = service({
      presets: { carrier: { circuitBreaker: { minimumCalls: 1 }, bulkhead: { maxConcurrent: 1 } } },
    });

    expect(svc.preset('carrier')).toBe(svc.preset('carrier'));
    const breaker = svc.circuitBreaker('carrier');

    expect(svc.preset('carrier').circuitBreaker).toBe(breaker);
    expect(svc.bulkhead('carrier').stats().maxConcurrent).toBe(1);
    expect(() => svc.preset('nope')).toThrow("Unknown resilience preset 'nope' (known: carrier)");
  });

  test('defaults fill enabled stages but never enable one', async () => {
    const { svc } = service({ defaults: { retry: { attempts: 2, backoff: fast }, timeout: 10 } });
    let n = 0;

    await expect(svc.create({ retry: {} }).execute(() => (n++, fail()))).rejects.toThrow();
    expect(n).toBe(2);
    // No timeout stage was asked for: the default timeout doesn't apply.
    expect(await svc.create({}).execute(() => Bun.sleep(20).then(() => 'slow ok'))).toBe('slow ok');
  });

  test('bad module options fail at construction', () => {
    expect(() => new ResilienceService({ presets: { p: { retry: { attempts: -1 } } } })).toThrow(
      "preset 'p'.retry.attempts",
    );
    expect(() => new ResilienceService({ defaults: { timeout: -5 } })).toThrow('timeout');
  });

  test('currentAttempt() works at the start of a callback, and only there', async () => {
    const { svc } = service();
    const seen: number[] = [];
    let late: unknown;

    await svc.create({ retry: { attempts: 2, backoff: fast } }).execute(async () => {
      const { attempt, signal } = currentAttempt();

      expect(signal).toBeInstanceOf(AbortSignal);
      seen.push(attempt);
      await Bun.sleep(0);

      try {
        currentAttempt();
      } catch (e) {
        late = e;
      }

      if (attempt === 1) fail();
    });
    expect(seen).toEqual([1, 2]);
    expect(String(late)).toContain('before any await');
    expect(() => currentAttempt()).toThrow('outside a resilient call');
  });
});
