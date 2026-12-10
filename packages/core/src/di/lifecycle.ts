import type { FrameworkLoggerFactory } from '../interfaces/call-observer.interface';

/** Lifecycle hooks (onModuleInit, onApplicationShutdown...) over every tracked instance. */
export class LifecycleHooks {
  /** Per hook, the instances it already ran on. */
  private readonly hooksRun = new Map<string, Set<unknown>>();

  /** `instantiated`: the container's tracked instances (read on each run). */
  constructor(
    private readonly instantiated: readonly unknown[],
    /** Where a failed hook is reported: the app's logger, else the console. */
    private readonly logger: () => FrameworkLoggerFactory | undefined = () => undefined,
  ) {}

  /**
   * Call `hook` on every instance that has it, in construction order (or
   * reverse), at most once per instance, so instances created later (e.g.
   * guards built during route compilation) can be caught up by a second call.
   * With `isolate`, a throwing hook is logged and the rest still run. With `after`, an
   * instance that has that hook but hasn't completed it (it never ran, or threw) is skipped:
   * a failed boot tears down only what initialized.
   */
  async run(
    hook: string,
    arg?: unknown,
    options: { reverse?: boolean; isolate?: boolean; concurrent?: boolean; after?: string } = {},
  ): Promise<void> {
    let done = this.hooksRun.get(hook);
    if (!done) this.hooksRun.set(hook, (done = new Set()));
    const after = options.after;
    const completed = after === undefined ? undefined : this.hooksRun.get(after);
    const list = options.reverse ? [...this.instantiated].reverse() : [...this.instantiated];
    const run = async (instance: unknown): Promise<void> => {
      if (done.has(instance)) return;
      const fn = (instance as Record<string, unknown>)[hook];
      if (typeof fn !== 'function') return;
      if (
        after !== undefined &&
        typeof (instance as Record<string, unknown>)[after] === 'function' &&
        !completed?.has(instance)
      )
        return;
      try {
        await fn.call(instance, arg);
      } catch (error) {
        // Not marked done, so a retried init() runs this hook again.
        if (!options.isolate) throw error;
        const name = (instance as object).constructor?.name ?? 'provider';
        const logger = this.logger();
        if (logger) logger.forContext('bunavel').error(`${hook} failed in ${name}`, error);
        else console.error(`[bunavel] ${hook} failed in ${name}:`, error);
      }
      done.add(instance);
    };
    // Concurrent: every hook starts at once, so none waits on another's order.
    if (options.concurrent) await Promise.all(list.map(run));
    else for (const instance of list) await run(instance);
  }
}
