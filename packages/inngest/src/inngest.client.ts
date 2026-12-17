import type { SendEventPayload } from 'inngest';
import { InngestEventValidationError } from './errors';
import type { AnyEventType, InngestSendPayload } from './inngest.types';
import type { InngestClientOptions } from './interfaces/inngest-client-options.interface';
import { SdkInngest } from './utils/peers';

type SendOptions = Parameters<SdkInngest['send']>[1];
type SendResult = ReturnType<SdkInngest['send']>;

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
