import {
  currentModuleRef,
  instrumentationOf,
  observe,
  throwIfCallAborted,
} from '@bunavel/core/internal';
import type { ExecuteOptions } from './interfaces/execute-options.interface';
import type { HandlerEntry } from './interfaces/handler-def.interface';
import { DuplicateHandlerError } from './errors/duplicate-handler.error';
import { invoke } from './utils/invoke.util';
import { messageClassOf, nameOf } from './utils/message-class.util';

/** One handler per class: the shared core of CommandBus and QueryBus. */
export class HandlerRegistry {
  private readonly handlers = new Map<Function, HandlerEntry>();
  /** The app's observability hooks (the bus is built in its DI context). */
  private readonly instrumentation = instrumentationOf(currentModuleRef());

  constructor(
    private readonly kind: 'command' | 'query',
    private readonly notFound: (name: string) => Error,
  ) {}

  /** Throws DuplicateHandlerError if `type` has a handler already. */
  register(type: Function, entry: HandlerEntry): void {
    const existing = this.handlers.get(type);

    if (existing) {
      throw new DuplicateHandlerError(this.kind, nameOf(type), [
        `${existing.label} (in ${existing.module})`,
        `${entry.label} (in ${entry.module})`,
      ]);
    }

    this.handlers.set(type, entry);
  }

  has(type: Function): boolean {
    return this.handlers.has(type);
  }

  /**
   * Runs the message's handler. Rejects (never throws) on a bad message, a missing handler, or
   * when the call it runs in (a request, a message) was aborted: a checkpoint.
   */
  dispatch(message: object, options: ExecuteOptions | undefined): Promise<unknown> {
    let entry: HandlerEntry | undefined;

    try {
      throwIfCallAborted();
      const type = messageClassOf(message, this.kind);

      entry = this.handlers.get(type);

      if (!entry) throw this.notFound(nameOf(type));
    } catch (error) {
      return Promise.reject(error);
    }

    const name = entry.label;

    return observe(
      this.instrumentation,
      () => ({
        kind: 'internal',
        op: this.kind,
        name: nameOf(messageClassOf(message, this.kind)),
        attributes: { 'bunavel.cqrs.handler': name },
      }),
      () =>
        invoke(entry!, options?.scope, (handler) =>
          (handler as { execute(m: object): unknown }).execute(message),
        ),
    );
  }
}
