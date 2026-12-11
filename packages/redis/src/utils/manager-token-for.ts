import { InjectionToken } from '@bunavel/core';
import type { RedisConnectionManager } from '../redis-connection-manager';

const managerTokens = new Map<string, InjectionToken<RedisConnectionManager>>();

export function managerTokenFor(name: string | undefined): InjectionToken<RedisConnectionManager> {
  const key = name ?? 'default';
  let t = managerTokens.get(key);

  if (!t)
    managerTokens.set(
      key,
      (t = new InjectionToken<RedisConnectionManager>(`RedisConnectionManager(${key})`)),
    );

  return t;
}
