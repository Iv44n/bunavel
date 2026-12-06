import { ContainerState } from './container-state';

/** Lifecycle hooks (onModuleInit, onApplicationShutdown...) over every tracked instance. */
export abstract class ContainerLifecycle extends ContainerState {
  /**
   * Call `hook` on every instance that has it, in construction order (or
   * reverse), at most once per instance, so instances created later (e.g.
   * guards built during route compilation) can be caught up by a second call.
   * With `isolate`, a throwing hook is logged and the rest still run.
   */
  async runHook(
    hook: string,
    arg?: unknown,
    options: { reverse?: boolean; isolate?: boolean; concurrent?: boolean } = {},
  ): Promise<void> {
    let done = this.hooksRun.get(hook);
    if (!done) this.hooksRun.set(hook, (done = new Set()));
    const list = options.reverse ? [...this.instantiated].reverse() : [...this.instantiated];
    const run = async (instance: unknown): Promise<void> => {
      if (done.has(instance)) return;
      const fn = (instance as Record<string, unknown>)[hook];
      if (typeof fn !== 'function') return;
      try {
        await fn.call(instance, arg);
      } catch (error) {
        // Not marked done, so a retried init() runs this hook again.
        if (!options.isolate) throw error;
        console.error(
          `[bunavel] ${hook} failed in ${(instance as object).constructor?.name ?? 'provider'}:`,
          error,
        );
      }
      done.add(instance);
    };
    // Concurrent: every hook starts at once, so none waits on another's order.
    if (options.concurrent) await Promise.all(list.map(run));
    else for (const instance of list) await run(instance);
  }
}
