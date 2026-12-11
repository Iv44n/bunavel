import { inject, Module, ModuleRef, type DynamicModule, type Token } from '@bunavel/core';
import type {
  LoggerModuleAsyncOptions,
  LoggerModuleOptions,
} from './interfaces/logger-module-options.interface';
import type { ResolvedLoggerOptions } from './interfaces/resolved-logger-options.interface';
import { Logger, loggerOf } from './logger';
import { LoggerCore } from './logger-core';
import { LOGGER_OPTIONS } from './logger.constants';
import { AccessLog } from './observe/access-log';
import { FrameworkLoggers } from './observe/framework-loggers';
import { LogObserver } from './observe/log-observer';
import { resolveOptions } from './utils/resolve-options';

/**
 * Hooks the logger into the app: request ids and access logs for every observed call, and
 * the default logger of bunavel's packages. Built at boot; on shutdown (last, as everything
 * logs through it) it flushes and closes the output.
 */
class LoggerLifecycle {
  private readonly logger = inject(Logger);
  private readonly options = inject(LOGGER_OPTIONS);
  private readonly instrumentation = inject(ModuleRef).container.instrumentation;
  private readonly unobserve: () => void;

  constructor() {
    const { requestId, accessLog, frameworkLogs } = this.options;

    this.unobserve = this.instrumentation.observe(
      new LogObserver(requestId, new AccessLog(this.logger, accessLog)),
    );

    if (frameworkLogs) this.instrumentation.logger = new FrameworkLoggers(this.logger);
  }

  /** After every app shutdown hook (see AFTER_SHUTDOWN_HOOK): their lines are still written. */
  async onFrameworkShutdown(): Promise<void> {
    this.unobserve();
    await this.logger.core.close();

    if (this.instrumentation.logger instanceof FrameworkLoggers)
      this.instrumentation.logger = undefined;
  }
}

/**
 * Structured logging, global:
 *
 *   LoggerModule.forRoot({ level: 'info', format: 'auto', redact: ['*.password'] })
 *
 * Then `inject(Logger)` or `@InjectLogger('Users')` anywhere. Lines carry the request id of
 * the request, message or job they are written in; requests, messages and jobs get access log
 * lines; bunavel's packages log through it unless given a logger of their own.
 */
@Module({})
export class LoggerModule {
  static forRoot(options: LoggerModuleOptions = {}): DynamicModule {
    // Validated now, so a bad option fails where forRoot() is called.
    const resolved = resolveOptions(options);

    return LoggerModule.build({ useFactory: () => resolved });
  }

  static forRootAsync(options: LoggerModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => LoggerModuleOptions | Promise<LoggerModuleOptions>;

    return {
      ...LoggerModule.build({
        inject: options.inject,
        useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
      }),
      imports: options.imports,
    };
  }

  private static build(factory: {
    useFactory: (...deps: never[]) => ResolvedLoggerOptions | Promise<ResolvedLoggerOptions>;
    inject?: Token[];
  }): DynamicModule {
    return {
      module: LoggerModule,
      global: true,
      providers: [
        { provide: LOGGER_OPTIONS, ...factory },
        {
          provide: Logger,
          inject: [LOGGER_OPTIONS],
          useFactory: (options: ResolvedLoggerOptions) => loggerOf(new LoggerCore(options)),
        },
        LoggerLifecycle,
      ],
      exports: [Logger, LOGGER_OPTIONS],
    };
  }
}
