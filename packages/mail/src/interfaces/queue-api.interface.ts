import type { Class, DynamicModule, StandardSchemaV1, Token } from '@bunavel/core';
import type { MailJobOptions } from './mail-job.interface';

/** A `@Process` handler, in method syntax so a handler that types its own job (bivariant) fits. */
interface ProcessMethodShape {
  method(job: unknown, token?: string, signal?: AbortSignal): unknown;
}
type ProcessMethod = ProcessMethodShape['method'];

/**
 * The part of `@bunavel/queue` used here, typed locally: it is an optional peer, so this
 * file must typecheck without it.
 */
export interface QueueApi {
  Processor(
    queue: string,
    options?: Record<string, unknown>,
  ): (target: Class, ctx: ClassDecoratorContext) => void;
  Process(name: string): (value: ProcessMethod, ctx: ClassMethodDecoratorContext) => void;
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
