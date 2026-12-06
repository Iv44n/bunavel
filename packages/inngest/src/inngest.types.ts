import type { Register } from '@bunavel/http';
import type {
  EventMeta,
  EventType,
  InngestFunction,
  SendEventPayload,
  StandardSchemaV1,
} from 'inngest';

export type Awaitable<T> = T | Promise<T>;

export type AnyEventType = EventType<string, StandardSchemaV1<Record<string, unknown>> | undefined>;

/**
 * The event types registered app-wide, as a list or a record of `eventType()` results:
 * `declare module 'bunavel' { interface Register { inngestEvents: typeof events } }`.
 */
type Registered = Register extends { inngestEvents: infer E } ? E : never;

/** Union of the registered `EventType`s (never when nothing is registered). */
export type RegisteredEventType = Registered extends readonly (infer T)[]
  ? Extract<T, AnyEventType>
  : Registered extends Record<string, infer T>
    ? Extract<T, AnyEventType>
    : never;

/** The registered event names (never when nothing is registered). */
export type RegisteredEventName = RegisteredEventType['name'];

type DataOf<E> =
  E extends EventType<string, infer S>
    ? S extends StandardSchemaV1<infer D>
      ? D
      : Record<string, unknown> | undefined
    : never;

/** A payload for one registered event: its name and the data its schema expects. */
export type RegisteredEventPayload = RegisteredEventType extends infer E
  ? E extends AnyEventType
    ? ([E['schema']] extends [undefined]
        ? { name: E['name']; data?: Record<string, unknown> }
        : { name: E['name']; data: DataOf<E> }) & {
        id?: string;
        ts?: number;
        v?: string;
        meta?: EventMeta;
      }
    : never
  : never;

/** What `eventType().create()` returns: typed and validated by its own event type. */
type CreatedEvent = ReturnType<AnyEventType['create']>;

/**
 * What `send()` accepts: with registered events, only their names and typed data, or
 * any `eventType().create()` result (one payload or an array); otherwise anything the
 * SDK accepts.
 */
export type InngestSendPayload = [RegisteredEventType] extends [never]
  ? SendEventPayload
  : RegisteredEventPayload | CreatedEvent | (RegisteredEventPayload | CreatedEvent)[];

/** One trigger, or several: `eventType()`, `cron()`, `invoke()` or plain trigger objects. */
export type InngestTriggers =
  | InngestFunction.Trigger<string>
  | readonly InngestFunction.Trigger<string>[]
  | undefined;
