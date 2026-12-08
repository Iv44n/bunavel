import type { ICommand, IEvent } from './message.interface';

/** An error no caller could catch: from an event handler, a saga, or a saga's command. */
export interface UnhandledExceptionInfo {
  /** What was thrown (or rejected with). */
  exception: unknown;
  /** The event being handled, or the command a saga dispatched. */
  cause: IEvent | ICommand | undefined;
  /**
   * - `event-handler`: an `@EventsHandler` threw or rejected.
   * - `saga`: a saga's stream failed (the saga is restarted).
   * - `saga-command`: a command a saga yielded failed (or had no handler).
   */
  source: 'event-handler' | 'saga' | 'saga-command';
  /** `Class.method` of the handler or saga. */
  handler: string;
}
