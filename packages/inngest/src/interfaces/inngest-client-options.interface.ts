import type { ClientOptions } from 'inngest';
import type { AnyEventType } from '../inngest.types';

export interface InngestClientOptions extends ClientOptions {
  /**
   * `eventType()`s to validate at runtime when sent as plain `{ name, data }` objects.
   * (The SDK validates `eventType().create()` payloads itself.)
   */
  events?: readonly AnyEventType[] | Readonly<Record<string, AnyEventType>>;
}
