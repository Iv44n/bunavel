import type { ModuleImport, Token } from '@bunavel/core';
import type { MailQueueOptions } from './mail-queue-options.interface';
import type { MailerOptions } from './mailer-options.interface';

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
