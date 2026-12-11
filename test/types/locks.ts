// Typechecked by tsconfig.types.json: what the lock decorators accept and refuse.
import { inject } from 'bunavel';
import {
  LeaderElection,
  Locks,
  OnOneInstance,
  WithoutOverlapping,
  type LockContext,
  type LeadershipLostReason,
} from 'bunavel/locks';
import { Cron, Interval, Timeout } from 'bunavel/schedule';

export class Jobs {
  // Stacks with the scheduler decorators, in either order, with or without a context.
  @Cron('0 * * * *')
  @OnOneInstance()
  async hourly(): Promise<void> {}

  @OnOneInstance({ key: 'nightly', context: true })
  @Cron('0 3 * * *')
  async nightly(lock?: LockContext): Promise<void> {
    const token: number | undefined = lock?.fencingToken;

    void token;
  }

  @Interval(1000)
  @OnOneInstance({ ttl: '10s', context: true })
  @WithoutOverlapping({ context: true })
  async sweep(lock?: LockContext) {
    lock?.signal.throwIfAborted();
  }

  @Timeout(500)
  @WithoutOverlapping({ ttl: 5000 })
  warm(): void {}

  // Any provider method: arguments stay the caller's; the context fills the optional last slot.
  @WithoutOverlapping({ key: 'reindex', context: true })
  async reindex(index: string, lock?: LockContext): Promise<number | undefined> {
    return lock ? index.length + lock.fencingToken : undefined;
  }

  @OnOneInstance()
  async plain(id: string): Promise<void> {
    void id;
  }

  // @ts-expect-error a skipped call returns undefined: Promise<number> can't hold it
  @OnOneInstance()
  async count(): Promise<number> {
    return 1;
  }

  // @ts-expect-error synchronous results are refused (the wrapper is async)
  @WithoutOverlapping()
  syncValue(): number | undefined {
    return 1;
  }

  // Without `context`, arguments pass through untouched: any parameters are fine.
  @OnOneInstance()
  async optionalOther(id?: string): Promise<void> {
    void id;
  }
  @WithoutOverlapping()
  async rest(...ids: string[]): Promise<void> {
    void ids;
  }
  @WithoutOverlapping()
  async unknownPayload(payload: unknown, batch = 100): Promise<void> {
    void payload;
    void batch;
  }
  @WithoutOverlapping()
  async generic<X>(x: X): Promise<void> {
    void x;
  }

  // @ts-expect-error a `lock?: LockContext` parameter without context: true would stay undefined
  @WithoutOverlapping()
  async forgot(lock?: LockContext): Promise<void> {
    void lock;
  }

  // With `context: true`, the last parameter must be exactly `lock?: LockContext`.
  // @ts-expect-error not a LockContext
  @OnOneInstance({ context: true })
  async ctxOther(id?: string): Promise<void> {
    void id;
  }
  // @ts-expect-error unknown would take any argument a caller passes
  @WithoutOverlapping({ context: true })
  async ctxUnknown(payload: unknown): Promise<void> {
    void payload;
  }
  // @ts-expect-error any, likewise
  @WithoutOverlapping({ context: true })
  async ctxAny(payload: any): Promise<void> {
    void payload;
  }
  // @ts-expect-error an unconstrained generic, likewise
  @WithoutOverlapping({ context: true })
  async ctxGeneric<X>(x: X): Promise<void> {
    void x;
  }
  // @ts-expect-error required: callers would have to pass it
  @WithoutOverlapping({ context: true })
  async ctxRequired(lock: LockContext): Promise<void> {
    void lock;
  }
  // @ts-expect-error a wider union: a caller could pass the string into the slot
  @WithoutOverlapping({ context: true })
  async ctxUnion(lock?: LockContext | string): Promise<void> {
    void lock;
  }
  // @ts-expect-error rest parameters have no slot
  @WithoutOverlapping({ context: true })
  async ctxRest(...ids: string[]): Promise<void> {
    void ids;
  }
  // @ts-expect-error no parameter at all
  @WithoutOverlapping({ context: true })
  async ctxNone(): Promise<void> {}

  // @ts-expect-error ttl strings need a unit
  @OnOneInstance({ ttl: '10' })
  async badTtl(): Promise<void> {}
}

export async function callers(jobs: Jobs) {
  // Normal callers don't pass the context.
  await jobs.nightly();
  const n: number | undefined = await jobs.reindex('users');

  void n;
  await jobs.plain('x');
  // @ts-expect-error the method's own parameters still apply
  await jobs.plain();
}

@LeaderElection('billing-leader')
export class Leader {
  onLeadershipAcquired(lock: LockContext) {
    void lock.fencingToken;
  }
  onLeadershipLost(reason: LeadershipLostReason) {
    void reason;
  }
}

@LeaderElection('only-acquired', { ttl: '15s' })
export class OnlyAcquired {
  async onLeadershipAcquired() {}
}

// @ts-expect-error a leader needs onLeadershipAcquired and/or onLeadershipLost
@LeaderElection('no-hooks')
export class NoHooks {
  work() {}
}

// @ts-expect-error hook parameters are checked
@LeaderElection('wrong-hook')
export class WrongHook {
  onLeadershipAcquired(name: string) {
    void name;
  }
}

export class UsesLocks {
  private readonly locks = inject(Locks);
  async run() {
    const lock = await this.locks.acquire('k', { wait: '2s', ttl: 10_000 });

    if (lock) {
      const t: number = lock.fencingToken;

      void t;
      await lock.release();
    }

    const out: string = await this.locks.withLock('k', (l) => String(l.fencingToken));

    void out;
    // @ts-expect-error wait takes a Duration
    await this.locks.acquire('k', { wait: 'soon' });
  }
}
