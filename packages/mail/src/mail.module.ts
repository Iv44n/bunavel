import {
  InjectionToken,
  Module,
  type DynamicModule,
  type ModuleImport,
  type Token,
} from '@bunavel/core';
import {
  Mailer,
  QUEUE,
  resolveMailerOptions,
  type MailerOptions,
  type MailQueueLink,
} from './mailer';
import {
  MAIL_QUEUE,
  mailQueueModule,
  resolveQueueOptions,
  type MailQueueOptions,
  type ResolvedMailQueue,
} from './queue';

export interface MailModuleOptions extends MailerOptions {
  /**
   * Enable `mailer.queue()` through `@bunavel/queue` (needs `QueueModule.forRoot()` in the
   * app): registers the queue (default name `'mail'`) and a processor that sends its jobs.
   */
  queue?: MailQueueOptions | true;
}

export interface MailModuleAsyncOptions {
  /** Modules whose exports the factory needs. */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => MailerOptions | Promise<MailerOptions>;
  /** Fixed here, not in the factory: the queue and its processor are registered before it runs. */
  queue?: MailQueueOptions | true;
}

export const MAIL_OPTIONS = new InjectionToken<MailerOptions>('MAIL_OPTIONS');

function createMailer(options: MailerOptions, link?: MailQueueLink): Mailer {
  const mailer = new Mailer(options);
  mailer[QUEUE] = link;
  return mailer;
}

/**
 * Email for the whole app: `inject(Mailer)` anywhere.
 *
 *   MailModule.forRoot({ from: 'Acme <hello@acme.dev>', transport: resend({ apiKey }) })
 */
@Module({})
export class MailModule {
  static forRoot(options: MailModuleOptions): DynamicModule {
    const { queue, ...mailer } = options ?? ({} as MailModuleOptions);
    // Validated now, so a bad option fails where forRoot() is called.
    resolveMailerOptions(mailer, 'MailModule.forRoot()');
    return MailModule.root(
      { provide: MAIL_OPTIONS, useValue: mailer },
      queue === undefined ? undefined : resolveQueueOptions(queue),
    );
  }

  static forRootAsync(options: MailModuleAsyncOptions): DynamicModule {
    if (typeof options?.useFactory !== 'function')
      throw new TypeError('MailModule.forRootAsync(): useFactory is required');
    const module = MailModule.root(
      {
        provide: MAIL_OPTIONS,
        inject: options.inject ?? [],
        useFactory: options.useFactory,
      },
      options.queue === undefined ? undefined : resolveQueueOptions(options.queue),
    );
    return { ...module, imports: [...(options.imports ?? []), ...(module.imports ?? [])] };
  }

  private static root(
    optionsProvider:
      | { provide: typeof MAIL_OPTIONS; useValue: MailerOptions }
      | {
          provide: typeof MAIL_OPTIONS;
          inject: Token[];
          useFactory: (...deps: never[]) => MailerOptions | Promise<MailerOptions>;
        },
    queue: ResolvedMailQueue | undefined,
  ): DynamicModule {
    const imports: ModuleImport[] = [];
    if (queue) {
      const loading = mailQueueModule(queue);
      // Awaited when the app scans its modules; until then, don't report it as unhandled.
      loading.catch(() => {});
      imports.push(loading);
    }
    return {
      module: MailModule,
      global: true,
      imports,
      providers: [
        optionsProvider,
        {
          provide: Mailer,
          inject: queue ? [MAIL_OPTIONS, MAIL_QUEUE] : [MAIL_OPTIONS],
          useFactory: (opts: MailerOptions, link?: MailQueueLink) => createMailer(opts, link),
        },
      ],
      exports: [Mailer, MAIL_OPTIONS],
    };
  }
}
