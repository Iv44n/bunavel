import type { OnEventOptions } from './on-event-options.interface';

export interface ListenerDef {
  key: string | symbol;
  events: Array<string | symbol>;
  options: OnEventOptions;
  /** Metadata object of the class that declared it. */
  owner: object;
}
