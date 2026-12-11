import { InjectionToken } from '@bunavel/core';
import type { ResolvedQueueConfig } from '../interfaces/resolved-queue-config.interface';

const configTokens = new Map<string, InjectionToken<ResolvedQueueConfig>>();

/** @internal Token of a resolved forRoot() config. */
export function configToken(key = 'default'): InjectionToken<ResolvedQueueConfig> {
  let token = configTokens.get(key);

  if (!token)
    configTokens.set(key, (token = new InjectionToken(`QueueModule.forRoot() config "${key}"`)));

  return token;
}
