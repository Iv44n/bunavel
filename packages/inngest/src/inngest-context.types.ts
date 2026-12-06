import type { Inngest as SdkInngest } from 'inngest';
import type { Inngest } from './inngest.client';
import type { InngestTriggers, RegisteredEventType } from './inngest.types';

/** `{ event: 'registered/name' }` → `{ event: EventType }`, so string triggers are typed too. */
type ResolveTrigger<T> = T extends { event: infer N extends string }
  ? [Extract<RegisteredEventType, { name: N }>] extends [never]
    ? T
    : Omit<T, 'event'> & { event: Extract<RegisteredEventType, { name: N }> }
  : T;
type ResolveTriggers<T> = T extends readonly unknown[]
  ? { -readonly [K in keyof T]: ResolveTrigger<T[K]> }
  : ResolveTrigger<T>;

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
