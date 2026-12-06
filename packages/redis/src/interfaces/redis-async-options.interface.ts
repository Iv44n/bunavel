import type { Token } from '@bunavel/core';
import type { RedisOptions } from './redis-options.interface';

export interface RedisAsyncOptions {
  name?: string;
  inject?: Token[];
  useFactory: (...deps: never[]) => RedisOptions | Promise<RedisOptions>;
}
