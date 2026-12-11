/** How long after a (re)connect a request no server received is published again. */
export const REPUBLISH_WINDOW = 10_000;
const FIRST_PROBE_DELAY = 25;
const MAX_PROBE_DELAY = 500;

/**
 * Whether a server may be subscribed to `pattern` now: 'yes' (PUBSUB NUMSUB counts one by
 * name), 'maybe' (only pattern subscriptions exist, NUMPAT: one may match), 'no'.
 */
export type ServerProbe = (pattern: string) => Promise<'yes' | 'maybe' | 'no'>;

interface Waiter {
  /** False once the request is gone (answered, timed out, cancelled, closed). */
  alive(): boolean;
  done(republish: boolean): void;
}

/**
 * Holds requests PUBLISH counted no receiver for, while the client and the servers reconnect
 * independently: for `window` ms after this client (re)connects, a server may not have
 * subscribed (again) yet. Requests on one pattern wait together on one probe (PUBSUB, with
 * backoff and jitter) and are released together once a server listens. When only a pattern
 * subscription might match, one request is released to find out (delivered() then releases
 * the rest). Outside the window, or on a Redis Cluster, nothing is held: PUBLISH there
 * counts only the receivers on the node it was sent to, so no receiver doesn't mean nobody
 * got it.
 */
export class RedisRepublisher {
  private until = 0;
  /** INFO said `cluster_enabled:1`, or INFO failed (unknown is taken as a cluster). */
  clustered = false;
  private readonly waits = new Map<string, Set<Waiter>>();
  /** The probe delay reached per pattern in this window: a pattern probed again backs off. */
  private readonly delays = new Map<string, number>();

  constructor(
    private readonly probe: ServerProbe,
    private readonly window = REPUBLISH_WINDOW,
  ) {}

  /** The client (re)connected: a server may need a while to subscribe again. */
  connected(): void {
    this.until = Date.now() + this.window;
    this.delays.clear();
  }

  /** Whether a request no server received is published again now. */
  get active(): boolean {
    return !this.clustered && Date.now() < this.until;
  }

  /**
   * Resolves true when the request should be published again, false once the window
   * closes, the request is gone, or close() was called (it is left to its timeout).
   */
  wait(pattern: string, alive: () => boolean): Promise<boolean> {
    return new Promise((resolve) => {
      let set = this.waits.get(pattern);
      const first = !set;

      if (!set) this.waits.set(pattern, (set = new Set()));

      set.add({ alive, done: resolve });

      if (first) void this.watch(pattern, set);
    });
  }

  /** A request published again on `pattern` was received: the ones waiting go too. */
  delivered(pattern: string): void {
    const set = this.waits.get(pattern);

    if (set) this.release(pattern, set, true);
  }

  /** Release every waiting request (false). */
  close(): void {
    for (const [pattern, set] of this.waits) this.release(pattern, set, false);
  }

  private async watch(pattern: string, set: Set<Waiter>): Promise<void> {
    for (;;) {
      const delay = this.delays.get(pattern) ?? FIRST_PROBE_DELAY;

      this.delays.set(pattern, Math.min(delay * 2, MAX_PROBE_DELAY));
      // Jitter: requests of many clients on one pattern don't probe in step.
      await Bun.sleep(delay * (0.5 + Math.random()));

      if (this.waits.get(pattern) !== set) return;

      for (const w of set)
        if (!w.alive()) {
          set.delete(w);
          w.done(false);
        }

      if (set.size === 0 || !this.active) return this.release(pattern, set, false);

      const listening = await this.probe(pattern).catch(() => 'no' as const);

      if (this.waits.get(pattern) !== set) return;

      if (listening === 'yes') return this.release(pattern, set, true);

      if (listening === 'maybe') {
        // One request finds out; the others wait for delivered() or the next probe.
        const canary = set.values().next().value;

        if (canary) {
          set.delete(canary);
          canary.done(true);
        }
      }
    }
  }

  private release(pattern: string, set: Set<Waiter>, republish: boolean): void {
    if (this.waits.get(pattern) === set) this.waits.delete(pattern);

    for (const w of set) w.done(republish);

    set.clear();
  }
}
