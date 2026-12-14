import { appLogger, isThenable } from '@bunavel/core/internal';
import { inject } from '@bunavel/core';
import { consoleLogger, CQRS_OPTIONS } from './cqrs.constants';
import type { CqrsLogger } from './interfaces/cqrs-logger.interface';
import type { UnhandledExceptionInfo } from './interfaces/unhandled-exception-info.interface';

type Listener = (info: UnhandledExceptionInfo) => unknown;

/** Removes the subscriber: call it, or call its `unsubscribe()`. Idempotent. */
export type Unsubscribe = (() => void) & { unsubscribe(): void };

/**
 * Errors nobody awaits: event handlers, sagas, and commands sagas dispatch. Subscribers get
 * each one; with no subscriber, it is logged. Either way the publisher carries on.
 */
export class UnhandledExceptionBus {
  /** Where errors go with no subscriber (and where a throwing subscriber is reported). */
  logger: CqrsLogger =
    inject(CQRS_OPTIONS, { optional: true })?.logger ?? appLogger('bunavel:cqrs', consoleLogger);
  private listeners: readonly Listener[] = [];

  /**
   * Calls `listener` for every unhandled exception. Returns a function that unsubscribes
   * (also available as its `.unsubscribe()`).
   */
  subscribe(listener: Listener): Unsubscribe {
    if (typeof listener !== 'function')
      throw new TypeError('UnhandledExceptionBus.subscribe() takes a function');

    this.listeners = [...this.listeners, listener];
    const off = (() => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    }) as Unsubscribe;

    off.unsubscribe = off;

    return off;
  }

  /** @internal A warning for the logger (its `warn`, else its `error`). */
  warn(message: string): void {
    try {
      if (this.logger.warn) this.logger.warn(message);
      else this.logger.error(message, undefined);
    } catch {
      // A broken logger must not break the buses.
    }
  }

  /** Reports an exception: to every subscriber, or to the logger if there is none. */
  publish(info: UnhandledExceptionInfo): void {
    const listeners = this.listeners;

    if (listeners.length === 0) {
      this.log(`unhandled exception in ${info.handler} (${info.source})`, info.exception);

      return;
    }

    for (const listener of listeners) {
      try {
        const result = listener(info);

        if (isThenable(result)) {
          Promise.resolve(result).catch((error: unknown) => this.subscriberFailed(error));
        }
      } catch (error) {
        this.subscriberFailed(error);
      }
    }
  }

  private subscriberFailed(error: unknown): void {
    this.log('an UnhandledExceptionBus subscriber threw', error);
  }

  private log(message: string, error: unknown): void {
    try {
      this.logger.error(message, error);
    } catch {
      // A broken logger must not break the buses.
    }
  }
}
