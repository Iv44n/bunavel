import type { COMMAND_RESULT, QUERY_RESULT } from './cqrs.constants';
import type { EventStream } from './event-stream';
import type { ICommand, IEvent } from './interfaces/message.interface';
import type { Subscribable } from './interfaces/subscribable.interface';

/** A class whose instances are messages (commands, queries, events). */
export type MessageClass<T extends object = object> = new (...args: never[]) => T;

/** The result a `Command<T>` or `Query<T>` declares; `unknown` for an untyped message. */
export type ResultOf<M> = M extends { readonly [COMMAND_RESULT]: infer R }
  ? R
  : M extends { readonly [QUERY_RESULT]: infer R }
    ? R
    : unknown;

/**
 * A message that extends neither `Command<T>` nor `Query<T>`: its result is whatever you
 * state. (A typed command isn't one, so it can't be sent through the QueryBus.)
 */
export type Untyped = object & {
  readonly [COMMAND_RESULT]?: never;
  readonly [QUERY_RESULT]?: never;
};

/** Anything but a `Query<T>` (what `@CommandHandler` takes). */
export type NotQuery = { readonly [QUERY_RESULT]?: never };
/** Anything but a `Command<T>` (what `@QueryHandler` takes). */
export type NotCommand = { readonly [COMMAND_RESULT]?: never };

/** What a saga yields: a command to dispatch, or nothing (skipped). */
export type SagaOutput = ICommand | null | undefined;

/** A saga returns an async iterable (or an iterable, or a subscribable) of commands. */
export type SagaResult =
  | AsyncIterable<SagaOutput>
  | Iterable<SagaOutput>
  | Subscribable<SagaOutput>;

/** A `@Saga()` method or property: events in, commands out. */
export type SagaFn = (events: EventStream<IEvent>) => SagaResult;
