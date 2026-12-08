/**
 * A command: an instance of a class, routed to its one handler by its constructor.
 * Extend `Command<TResult>` to have `commandBus.execute()` infer the result.
 */
export type ICommand = object;

/** A query: like a command, but meant to read. Extend `Query<TResult>` for a typed result. */
export type IQuery = object;

/** An event: an instance of a class, delivered to every handler of its constructor. */
export type IEvent = object;
