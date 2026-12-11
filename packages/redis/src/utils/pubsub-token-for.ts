import { InjectionToken, type Token } from '@bunavel/core';
import { RedisPubSub } from '../pubsub/redis-pubsub';

const pubsubTokens = new Map<string, InjectionToken<RedisPubSub>>();

/** `RedisPubSub` itself for the default connection; a named token otherwise. */
export function pubsubTokenFor(name: string | undefined): Token<RedisPubSub> {
  if (!name) return RedisPubSub;

  let t = pubsubTokens.get(name);

  if (!t) pubsubTokens.set(name, (t = new InjectionToken<RedisPubSub>(`RedisPubSub(${name})`)));

  return t;
}
