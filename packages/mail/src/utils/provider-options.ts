import type { PreparedMessage } from '../interfaces/prepared-message.interface';

/** A provider-specific option bag from `message.provider[name]`, or `{}`. */
export function providerOptions(message: PreparedMessage, name: string): Record<string, unknown> {
  return message.provider[name] ?? {};
}
