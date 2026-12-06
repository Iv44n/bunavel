import type { Class, DynamicModule, StandardSchemaV1, Token } from '@bunavel/core';
import type { MailJobOptions } from './mail-job.interface';

/**
 * The part of `@bunavel/queue` used here, typed locally: it is an optional peer, so this
 * file must typecheck without it.
 */
export interface QueueApi {
  Processor(
    queue: string,
    options?: Record<string, unknown>,
  ): (target: Class, ctx: ClassDecoratorContext) => void;
  Process(
    name: string,
  ): (value: (...args: never[]) => unknown, ctx: ClassMethodDecoratorContext) => void;
  QueueModule: {
    registerQueue(options: {
      name: string;
      jobs: Record<string, StandardSchemaV1>;
      configKey?: string;
      defaultJobOptions?: MailJobOptions;
    }): DynamicModule;
  };
  UnrecoverableError: new (message: string) => Error;
  queueToken(name: string): Token;
}
