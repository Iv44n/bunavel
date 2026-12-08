/**
 * Whether the subscriber connection is mid-change: its first connect, or a re-subscribe
 * after a reconnect. RedisPubSub.ready() waits on it; each change ending wakes the waiters.
 */
export class SubscriberReadiness {
  private waiters: Array<() => void> = [];
  private opening = false;
  private resubscribing = 0;

  /** No first connect nor re-subscribe is in progress. */
  get settled(): boolean {
    return !this.opening && this.resubscribing === 0;
  }

  /** Track the first connect: `opened` settles when it ends, either way. */
  opened(opened: Promise<unknown>): void {
    this.opening = true;
    void opened
      .finally(() => {
        this.opening = false;
        this.wake();
      })
      .catch(() => {});
  }

  /** A re-subscribe starts; call the returned function once it ends, either way. */
  resubscribe(): () => void {
    this.resubscribing++;
    return () => {
      this.resubscribing--;
      this.wake();
    };
  }

  /** Resolves at the next change (or wake()). */
  changed(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  wake(): void {
    for (const wake of this.waiters.splice(0)) wake();
  }
}
