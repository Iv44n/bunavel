import type { OnRedisMessageOptions } from './on-redis-message-options.interface';

export interface ListenerDef {
  key: string | symbol;
  channels: string[];
  options: OnRedisMessageOptions;
}
