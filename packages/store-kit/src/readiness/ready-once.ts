/**
 * A store's setup (migrate, or check the schema) run once before its first use: every caller
 * shares the one run. A failed run is forgotten, so the next call tries again (a database that
 * was down at boot).
 */
export class ReadyOnce {
  private running: Promise<void> | undefined;

  constructor(private readonly setUp: () => Promise<void>) {}

  /** The setup's run: started by the first call, shared by the rest. */
  ready(): Promise<void> {
    return (this.running ??= this.setUp().catch((error: unknown) => {
      this.running = undefined;
      throw error;
    }));
  }
}
