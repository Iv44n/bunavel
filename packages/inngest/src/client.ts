import type { Register } from '@bunavel/http';
import {
  Inngest as SdkInngest,
  type ClientOptions,
  type EventMeta,
  type EventType,
  type InngestFunction,
  type SendEventPayload,
  type StandardSchemaV1,
} from 'inngest';

type AnyEventType = EventType<string, StandardSchemaV1<Record<string, unknown>> | undefined>;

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

type SendOptions = Parameters<SdkInngest['send']>[1];
type SendResult = ReturnType<SdkInngest['send']>;

export interface InngestClientOptions extends ClientOptions {
  /**
   * `eventType()`s to validate at runtime when sent as plain `{ name, data }` objects.
   * (The SDK validates `eventType().create()` payloads itself.)
   */
  events?: readonly AnyEventType[] | Readonly<Record<string, AnyEventType>>;
}

/**
 * `send()` refused an event whose data doesn't match its schema; nothing was sent. `issues`
 * are the schema's (Standard Schema: `{ message, path }`), so `validationErrors()` from
 * `bunavel` maps this error to a 400 with them, like any schema error thrown in a handler.
 */
export class InngestEventValidationError extends Error {
  override readonly name = 'InngestEventValidationError';

  constructor(
    /** The event's name. */
    readonly eventName: string,
    readonly issues: readonly StandardSchemaV1.Issue[],
  ) {
    super(
      `Invalid data for Inngest event "${eventName}": ${issues
        .map((i) => {
          const path = (i.path ?? [])
            .map((p) => String(typeof p === 'object' && p !== null ? p.key : p))
            .join('.');
          return path ? `${path}: ${i.message}` : i.message;
        })
        .join(', ')}`,
    );
  }
}

/**
 * The Inngest client (`inject(Inngest)`): the SDK's `Inngest` class, with `send()` typed
 * by the events registered in `Register['inngestEvents']`, and plain `{ name, data }`
 * payloads of those events validated by their schema like `eventType().create()`.
 */
export class Inngest extends SdkInngest {
  readonly #events = new Map<string, AnyEventType>();

  constructor(options: InngestClientOptions) {
    const { events, ...clientOptions } = options;
    super(clientOptions);
    const list = Array.isArray(events) ? events : Object.values(events ?? {});
    for (const e of list as AnyEventType[]) this.#events.set(e.name, e);
  }

  override send(payload: InngestSendPayload, options?: SendOptions): SendResult;
  override send(payload: SendEventPayload, options?: SendOptions): SendResult {
    // send() runs each payload's validate() before sending anything. Ours throw an
    // InngestEventValidationError with the schema's issues; the SDK's join them into a message.
    const one = (p: object): object => {
      const { name, data, validate, ...rest } = p as {
        name?: unknown;
        data?: unknown;
        validate?: unknown;
      };
      const type = typeof name === 'string' ? this.#events.get(name) : undefined;
      if (type?.schema) {
        const schema = type.schema;
        return {
          ...type.create(data as never, rest as never),
          validate: async () => {
            const result = await schema['~standard'].validate(data);
            if (result.issues) throw new InngestEventValidationError(name as string, result.issues);
          },
        };
      }
      if (typeof validate !== 'function') return p;
      // An eventType().create() result of an event not passed as `events`: keep the SDK's
      // check, with its message as the one issue.
      return {
        ...p,
        validate: async () => {
          try {
            await (validate as () => Promise<void>)();
          } catch (error) {
            throw new InngestEventValidationError(String(name), [
              { message: error instanceof Error ? error.message : String(error) },
            ]);
          }
        },
      };
    };
    const mapped = Array.isArray(payload)
      ? payload.map((p: object) => one(p))
      : one(payload as object);
    return super.send(mapped as SendEventPayload, options);
  }
}

// ---- handler context ----

/** `{ event: 'registered/name' }` → `{ event: EventType }`, so string triggers are typed too. */
type ResolveTrigger<T> = T extends { event: infer N extends string }
  ? [Extract<RegisteredEventType, { name: N }>] extends [never]
    ? T
    : Omit<T, 'event'> & { event: Extract<RegisteredEventType, { name: N }> }
  : T;
type ResolveTriggers<T> = T extends readonly unknown[]
  ? { -readonly [K in keyof T]: ResolveTrigger<T[K]> }
  : ResolveTrigger<T>;

/** One trigger, or several: `eventType()`, `cron()`, `invoke()` or plain trigger objects. */
export type InngestTriggers =
  | InngestFunction.Trigger<string>
  | readonly InngestFunction.Trigger<string>[]
  | undefined;

declare const typedClient: Inngest;
type SdkTriggers = Parameters<SdkInngest['createFunction']>[0]['triggers'];
type CreateWith<T extends InngestTriggers> = typeof typedClient.createFunction<
  Extract<ResolveTriggers<T>, SdkTriggers>
>;

/**
 * The handler's argument for these triggers, exactly as `createFunction()` types it:
 * `{ event, events, step, group, runId, attempt, logger, ... }`. String event triggers
 * of registered events are typed like their `eventType()`.
 *
 * ```ts
 * @InngestFunction({ id: 'process-order', triggers: [orderPlaced] })
 * async process({ event, step }: InngestContext<[typeof orderPlaced]>) {}
 * ```
 */
export type InngestContext<T extends InngestTriggers = undefined> = Parameters<
  Parameters<CreateWith<T>>[1]
>[0];
