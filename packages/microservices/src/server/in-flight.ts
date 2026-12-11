/** Counts handlers in flight (until their last reply is written), so close() can wait for them. */
export class InFlight {
  private count = 0;
  private waiters: Array<() => void> = [];

  get size(): number {
    return this.count;
  }

  /** Counts one; call the returned function once, when it is done. */
  start(): () => void {
    this.count++;
    let done = false;

    return () => {
      if (done) return;

      done = true;

      if (--this.count === 0) for (const wake of this.waiters.splice(0)) wake();
    };
  }

  /** Resolves true once nothing is in flight, or false after `timeout` ms. */
  idle(timeout: number): Promise<boolean> {
    if (this.count === 0) return Promise.resolve(true);

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };

      this.waiters.push(wake);

      // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms: those mean no limit.
      if (Number.isFinite(timeout) && timeout >= 0 && timeout <= 2 ** 31 - 1) {
        timer = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== wake);
          resolve(false);
        }, timeout);
      }
    });
  }
}
