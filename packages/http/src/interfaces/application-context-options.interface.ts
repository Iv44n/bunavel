import type { FrameworkLogger, FrameworkLoggerFactory } from '@bunavel/core/internal';

/** `Bunavel.createApplicationContext(AppModule, options)`. */
export interface ApplicationContextOptions {
  /**
   * Where the framework's own lines go (lifecycle hook errors, package warnings) until a
   * LoggerModule in the app takes over: a logger, a per-context factory, or `false` for
   * none. Default: the console.
   */
  logger?: FrameworkLogger | FrameworkLoggerFactory | false;
  /**
   * When booting fails (a provider throws, an onModuleInit or onApplicationBootstrap hook
   * rejects): `false` (default) shuts down what was built and rejects with the error; `true`
   * shuts down, logs the error and exits the process with code 1, for scripts that should
   * just stop.
   */
  abortOnError?: boolean;
}

/** `ctx.get(Token, options)` and `ctx.select(Module).get(Token, options)`. */
export interface GetOptions {
  /**
   * Look only at the selected module's own providers. Default false: the module's view
   * (its imports' exports, global modules), then every other module of the app.
   */
  strict?: boolean;
}
