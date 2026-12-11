import { InjectionToken, type Token } from '@bunavel/core';
import { Redis } from '../redis.constants';

const tokens = new Map<string, InjectionToken<Redis>>();

export function tokenFor(name: string | undefined): Token<Redis> {
  if (!name) return Redis;

  let t = tokens.get(name);

  if (!t) tokens.set(name, (t = new InjectionToken<Redis>(`Redis(${name})`)));

  return t;
}
