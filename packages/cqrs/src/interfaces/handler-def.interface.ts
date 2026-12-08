import type { Binding } from '@bunavel/core/internal';
import type { MessageClass } from '../cqrs.types';

/** A handler found on a provider: how to get its instance, and its label for errors. */
export interface HandlerEntry {
  readonly binding: Binding<object>;
  /** `Class.method`. */
  readonly label: string;
  /** The module that provides it (for duplicate errors). */
  readonly module: string;
}

/** What a `@Saga()` decorator records on a class. */
export interface SagaDef {
  key: string | symbol;
}

/** What `@CommandHandler`/`@QueryHandler`/`@EventsHandler` record on a class. */
export type HandledTypes = MessageClass[];
