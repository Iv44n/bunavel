import type { ModuleImport } from '@bunavel/core';
import {
  Container,
  type FrameworkLogger,
  type FrameworkLoggerFactory,
  runAfterShutdown,
} from '@bunavel/core/internal';
import { bootstrap } from '../bootstrap';
import type { ApplicationContextOptions } from '../interfaces/application-context-options.interface';
import { SHUTDOWN_CONTROLLER } from '../shutdown/shutdown.constants';
import { StandaloneApplicationContext } from './standalone-context';

const silent: FrameworkLogger = { debug() {}, log() {}, warn() {}, error() {} };
/** How long a failed boot's teardown may take before the error is reported anyway. */
const FAILED_BOOT_TEARDOWN_MS = 10_000;

function loggerFactory(
  logger: NonNullable<ApplicationContextOptions['logger']>,
): FrameworkLoggerFactory {
  if (logger === false) return { forContext: () => silent };

  if (typeof logger !== 'object' || logger === null)
    throw new TypeError(
      'createApplicationContext(): logger must be a logger object, a forContext() factory or false',
    );

  if (typeof (logger as FrameworkLoggerFactory).forContext === 'function')
    return logger as FrameworkLoggerFactory;

  const own = logger as FrameworkLogger;

  for (const level of ['debug', 'log', 'warn', 'error'] as const)
    if (typeof own[level] !== 'function')
      throw new TypeError(
        `createApplicationContext(): logger must have debug(), log(), warn() and error(), or forContext() (missing ${level}())`,
      );

  return { forContext: () => own };
}

/**
 * Shuts down an app whose boot failed. It never served anything, so there is no beforeShutdown
 * phase (no pre-stop delay to wait out), and hooks reach only instances whose onModuleInit
 * completed: one that never initialized, or threw while doing so, isn't torn down.
 */
async function tearDown(container: Container): Promise<void> {
  for (const m of container.modules) {
    const record = m.records.get(SHUTDOWN_CONTROLLER);

    if (record?.state === 'done') (record.instance as AbortController).abort('close');
  }

  for (const hook of ['onModuleDestroy', 'beforeApplicationShutdown', 'onApplicationShutdown'])
    await container
      .runHook(hook, undefined, { reverse: true, isolate: true, after: 'onModuleInit' })
      .catch(() => {});

  await runAfterShutdown(container);
}

/** tearDown(), given at most FAILED_BOOT_TEARDOWN_MS, so the boot error is always reported. */
async function boundedTearDown(container: Container): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), FAILED_BOOT_TEARDOWN_MS);
  });

  try {
    const result = await Promise.race([tearDown(container).catch(() => {}), timedOut]);

    if (result === 'timeout')
      console.error(
        `[bunavel] shutting down after a failed boot took over ${FAILED_BOOT_TEARDOWN_MS}ms; giving up on it`,
      );
  } finally {
    clearTimeout(timer);
  }
}

/** The fatal boot error, always written: to the logger the caller gave, else to stderr. */
function reportFatal(options: ApplicationContextOptions, error: unknown): void {
  const message = 'application context failed to start';

  try {
    if (options.logger)
      return loggerFactory(options.logger).forContext('bunavel').error(message, error);
  } catch {}

  console.error(`[bunavel] ${message}:`, error);
}

/** `Bunavel.createApplicationContext()`. @internal */
export async function createApplicationContext(
  root: ModuleImport,
  options: ApplicationContextOptions = {},
): Promise<StandaloneApplicationContext> {
  const container = new Container();

  if (options.logger !== undefined)
    container.instrumentation.logger = loggerFactory(options.logger);

  try {
    const ctx = new StandaloneApplicationContext(container, await bootstrap(root, container));

    await ctx.init();

    return ctx;
  } catch (error) {
    // Logged first: shutting down closes the app's logger.
    if (options.abortOnError === true) reportFatal(options, error);

    // One path for a failure while building and one in a bootstrap hook.
    await boundedTearDown(container);

    if (options.abortOnError !== true) throw error;

    process.exit(1);
  }
}
