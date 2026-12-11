import type { AttemptContext } from './interfaces/attempt-context.interface';
import type { CircuitBreaker } from './interfaces/circuit-breaker.interface';
import type { ExecuteOptions } from './interfaces/execute-options.interface';
import type { Hooks } from './interfaces/hooks.interface';
import type { Stages } from './interfaces/stages.interface';
import { runStages } from './stages/retry.stage';
import { shouldFallBack } from './utils/should-fall-back';

/**
 * A set of stages to run calls through: from `service.preset(name)` or `service.create()`.
 * Its retry always applies (there is no HTTP method to check), so only wrap calls that are
 * safe to repeat.
 */
export class Policy {
  /** @internal */
  constructor(
    readonly name: string,
    /** @internal */ readonly stages: Stages,
    private readonly hooks: Hooks,
  ) {}

  /**
   *   const quotes = await policy.execute(({ signal }) => fetch(url, { signal }), { source: 'carrier.quotes' });
   */
  async execute<T>(
    fn: (ctx: AttemptContext) => T | PromiseLike<T>,
    options: ExecuteOptions<T> = {},
  ): Promise<T> {
    const source = options.source;

    if (!options.fallback) return runStages(this.stages, this.hooks, fn, options.signal, source);

    try {
      return await runStages(this.stages, this.hooks, fn, options.signal, source);
    } catch (error) {
      if (!shouldFallBack(error, options.fallbackIf, options.signal)) throw error;

      this.hooks.emit({ type: 'fallback', policy: this.name, source, error });

      return options.fallback(error);
    }
  }

  get circuitBreaker(): CircuitBreaker | undefined {
    return this.stages.breaker;
  }
}
