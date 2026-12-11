import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import type { MailQueueLink } from './interfaces/mail-queue-link.interface';
import type {
  MailModuleAsyncOptions,
  MailModuleOptions,
} from './interfaces/mail-module-options.interface';
import type { ResolvedMailQueue } from './interfaces/mail-queue-options.interface';
import type { MailerOptions } from './interfaces/mailer-options.interface';
import { MAIL_OPTIONS, MAIL_QUEUE } from './mail.constants';
import { createMailer } from './mail.providers';
import { Mailer } from './mailer/mailer';
import { resolveMailerOptions } from './mailer/resolve-mailer-options';
import { mailQueueModule } from './queue/mail-queue.module';
import { resolveQueueOptions } from './queue/resolve-queue-options';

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
