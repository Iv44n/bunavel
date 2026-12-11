import {
  frameworkLogger,
  instrumentationOf,
  type MetricPoint,
  type MetricSource,
} from '@bunavel/core/internal';
import { inject, ModuleRef, type Token } from '@bunavel/core';
import { SHUTDOWN_SIGNAL, type BeforeShutdown } from '@bunavel/http';
import { DEFAULT_CACHE_TTL, DEFAULT_TIMEOUT, HEALTH_OPTIONS } from './health.constants';
import type { HealthCheck, HealthStatus } from './health.types';
import type { HealthCheckOptions } from './interfaces/health-check-options.interface';
import type { HealthCheckResult } from './interfaces/health-check-result.interface';
import { checkTimeout } from './utils/define-indicator';
import { runCheck, type IndicatorOutcome } from './utils/run-check';
import { toResponse } from './utils/to-response';
import { uniqueNames } from './utils/validate-options';

const empty = (status: HealthStatus): HealthCheckResult => ({
  status,
  info: {},
  error: {},
  details: {},
});

/**
 * Runs health checks: `check([...])` resolves to `{ status, info, error, details }` and never
 * throws for a failing check. `respond([...])` is the same as a Response, 200 or 503, for a
 * custom endpoint.
 */
export class HealthCheckService implements BeforeShutdown {
  private readonly options = inject(HEALTH_OPTIONS);
  private readonly moduleRef = inject(ModuleRef);
  private readonly appLogger = frameworkLogger(
    () => instrumentationOf(this.moduleRef),
    'bunavel:health',
    {
      warn: (m) => console.warn(`[bunavel] ${m}`),
      log: (m) => console.log(`[bunavel] ${m}`),
    },
  );
  private readonly shutdownSignal = inject(SHUTDOWN_SIGNAL, { optional: true });
  private readonly lastStatus = new Map<string, 'up' | 'down'>();
  private shuttingDown = false;
  private cached: { result: HealthCheckResult; at: number } | undefined;
  private pendingReadiness: Promise<HealthCheckResult> | undefined;

  constructor() {
    // Metrics (TelemetryModule) read the readiness checks' status when they are collected.
    instrumentationOf(this.moduleRef)?.metricSources.add(this.metricSource);

    // Readiness flips the moment shutdown starts (app.close() or the signal), before any
    // hook. Block body: a value returned from an event listener is not wanted here.
    if (this.shutdownSignal?.aborted) this.flip();

    this.shutdownSignal?.addEventListener(
      'abort',
      () => {
        this.flip();
      },
      { once: true },
    );
  }

  /**
   * `health.status` (1 when readiness is ok) and `health.check.status` per check (1 up, 0
   * down), from readiness(), which caches for `cacheTtl`: scrapes don't run checks each time.
   */
  private readonly metricSource: MetricSource = async () => {
    const result = await this.readiness();
    const points: MetricPoint[] = [
      {
        name: 'health.status',
        value: result.status === 'ok' ? 1 : 0,
        description: 'Readiness: 1 when every check is up.',
      },
    ];

    for (const [name, entry] of Object.entries(result.details))
      points.push({
        name: 'health.check.status',
        value: entry.status === 'up' ? 1 : 0,
        attributes: { 'health.check.name': name },
        description: 'A readiness check: 1 up, 0 down.',
      });

    return points;
  };

  /** True once the app has started shutting down. */
  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  async check(checks: HealthCheck[], options: HealthCheckOptions = {}): Promise<HealthCheckResult> {
    if (this.shuttingDown && !options.ignoreShutdown) return empty('shutting_down');

    const timeout =
      options.timeout === undefined
        ? (this.options.timeout ?? DEFAULT_TIMEOUT)
        : checkTimeout('HealthCheckService.check()', options.timeout);

    uniqueNames(checks);
    const resolve = <T>(token: Token<T>): T | undefined => this.resolve(token);
    const outcomes = (
      await Promise.all(
        checks.map((c, i) =>
          runCheck(c, i, { timeout, staleAfter: this.options.staleAfter, resolve }),
        ),
      )
    ).flat();

    renameDuplicates(outcomes);
    this.logChanges(outcomes);

    const details =
      options.details ?? this.options.details ?? process.env.NODE_ENV !== 'production';
    const result = empty('ok');

    for (const { name, details: entry } of outcomes) {
      const shown = details ? entry : { status: entry.status };

      result.details[name] = shown;
      (entry.status === 'up' ? result.info : result.error)[name] = shown;
    }

    if (Object.keys(result.error).length > 0) result.status = 'error';

    return result;
  }

  /** `check()` as a JSON Response: 200 when `ok`, 503 otherwise. */
  async respond(checks: HealthCheck[], options?: HealthCheckOptions): Promise<Response> {
    return toResponse(await this.check(checks, options));
  }

  /** What `<path>/ready` answers: the module's `checks`, reused for `cacheTtl` ms. */
  readiness(): Promise<HealthCheckResult> {
    if (this.shuttingDown) return Promise.resolve(empty('shutting_down'));

    const ttl = this.options.cacheTtl ?? DEFAULT_CACHE_TTL;

    if (this.cached && performance.now() - this.cached.at < ttl)
      return Promise.resolve(this.cached.result);

    return (this.pendingReadiness ??= this.check(this.options.checks ?? [])
      .then((result) => {
        if (ttl > 0 && !this.shuttingDown) this.cached = { result, at: performance.now() };

        return result;
      })
      .finally(() => {
        this.pendingReadiness = undefined;
      }));
  }

  /** What `<path>/live` answers: always `ok` while the process can answer at all. */
  liveness(): HealthCheckResult {
    return empty('ok');
  }

  /**
   * Holds shutdown for `shutdownDelay` (`BeforeShutdown`: awaited before every module's
   * `onModuleDestroy`, whatever the import order), while the server keeps serving and
   * readiness, already flipped by SHUTDOWN_SIGNAL, answers `shutting_down`.
   */
  async beforeShutdown(): Promise<void> {
    this.flip();
    const delay = this.options.shutdownDelay ?? 0;

    if (delay > 0) await Bun.sleep(delay);
  }

  private flip(): void {
    this.shuttingDown = true;
    this.cached = undefined;
  }

  /**
   * A provider from HealthModule's view (its imports and global modules), else from any
   * module of the app, so a non-global StorageModule still counts.
   */
  private resolve<T>(token: Token<T>): T | undefined {
    const own = this.moduleRef.get(token, { optional: true });

    if (own !== undefined) return own;

    for (const mod of this.moduleRef.container.modules)
      if (mod.records.has(token)) return mod.get(token, { optional: true });

    return undefined;
  }

  private logChanges(outcomes: IndicatorOutcome[]): void {
    // The app's LoggerModule (context bunavel:health) or the console, unless a logger was given.
    const own = this.options.logger;
    const logger = own === undefined ? this.appLogger : own;
    const prefix = own === undefined ? '' : '[bunavel] ';

    for (const { name, details } of outcomes) {
      const previous = this.lastStatus.get(name);

      this.lastStatus.set(name, details.status);

      if (!logger || previous === details.status) continue;

      if (details.status === 'down') {
        const code = typeof details.code === 'string' ? ` (${details.code})` : '';
        const message = typeof details.message === 'string' ? `: ${details.message}` : '';

        logger.warn(`${prefix}health check "${name}" is down${message}${code}`);
      } else if (previous === 'down') {
        logger.log(`${prefix}health check "${name}" is up again`);
      }
    }
  }
}

/**
 * Two entries with one name (from indicator functions, whose keys are only known after
 * they run): the later one is reported down, under a suffixed key, rather than failing the
 * whole response.
 */
function renameDuplicates(outcomes: IndicatorOutcome[]): void {
  const seen = new Set<string>();

  for (const outcome of outcomes) {
    if (seen.has(outcome.name)) {
      let n = 2;

      while (seen.has(`${outcome.name}#${n}`)) n++;

      outcome.details = { status: 'down', message: `duplicate check name "${outcome.name}"` };
      outcome.name = `${outcome.name}#${n}`;
    }

    seen.add(outcome.name);
  }
}
