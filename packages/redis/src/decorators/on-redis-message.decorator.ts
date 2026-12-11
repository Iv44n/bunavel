import { ownList } from '@bunavel/core/internal';
import type { ListenerDef } from '../interfaces/listener-def.interface';
import type { OnRedisMessageOptions } from '../interfaces/on-redis-message-options.interface';
import { LISTENERS } from '../redis.constants';
import { normalize } from '../utils/normalize';

// Method syntax makes the parameter bivariant, so a `{ json: true }` method can type its value.
interface MessageMethodShape<This> {
  method(this: This, message: unknown, channel: string): unknown;
}
type MessageMethod<This> = MessageMethodShape<This>['method'];

/**
 * Subscribe a provider or controller method to one or more channels. Discovered
 * at bootstrap (`app.listen()` / `app.init()`), unsubscribed on shutdown. The
 * method gets `(message, channel)`; with `{ json: true }`, the parsed value.
 */
export function OnRedisMessage(
  channel: string | readonly string[],
  options: OnRedisMessageOptions = {},
) {
  const channels = normalize(channel);

  return <This>(
    _value: MessageMethod<This>,
    ctx: ClassMethodDecoratorContext<This, MessageMethod<This>>,
  ) => {
    ownList<ListenerDef>(ctx.metadata, LISTENERS).push({ key: ctx.name, channels, options });
  };
}
